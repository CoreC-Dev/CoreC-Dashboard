import { create } from 'zustand'
import { primeAlertAudio } from '@/lib/alertAudio'
import { reconcileAlerts } from '@/lib/ruleAlerts'
import { safePersist, safeRead } from '@/lib/storage'
import type { Alert, AlertEvent, LogEvent } from '@/types/models'

/**
 * alertStore — instance-level alert state shared by AlertStreamProvider
 * (global /logs + /alerts/stream) and AlertsPage: bounded event feed,
 * unread-error badge, DLQ fallback count, sound/notification prefs
 * persisted as '1'/'0' under corec_alert_* keys.
 */

const SOUND_KEY = 'corec_alert_sound'
const WARN_SOUND_KEY = 'corec_alert_warning_sound'
const NOTIF_KEY = 'corec_alert_notification'
/** Live-feed cap. */
export const MAX_ALERT_EVENTS = 50

/** Pref encoding: '1' = on, anything else = off. */
const readPref = (key: string): boolean => safeRead(key) === '1'
const writePref = (key: string, value: boolean): boolean => safePersist(key, value ? '1' : '0')

export type SnapshotStatus =
  | 'waiting'
  | 'loading'
  | 'ready'
  | 'error'
  | 'unsupported'
  | 'forbidden'
  | 'stale'
export type AckState = 'pending' | 'failed' | 'missing'

const emptySession = {
  snapshotStatus: 'waiting' as SnapshotStatus,
  snapshotAt: null,
  snapshotRefreshing: false,
  streamOpen: false,
  refreshAlerts: null,
  acknowledge: null,
  acknowledgements: new Map<string, AckState>(),
}

export const alertId = (alert: Alert) => JSON.stringify([alert.key, alert.first_fired])

function withRows(rows: Alert[], acknowledgements: ReadonlyMap<string, AckState>) {
  if (!acknowledgements.size) return { ruleAlerts: rows, acknowledgements }
  const active = new Set(rows.filter((row) => !row.acked).map(alertId))
  return {
    ruleAlerts: rows,
    acknowledgements: new Map([...acknowledgements].filter(([id]) => active.has(id))),
  }
}

interface AlertState {
  /** Warn/error events (level ≥ 4), newest first, capped at MAX_ALERT_EVENTS. */
  events: LogEvent[]
  /**
   * Active rule alerts from the engine registry,
   * hydrated by GET /alerts and kept current by WS /alerts/stream.
   * Oldest-first, mirroring the backend's order.
   */
  ruleAlerts: Alert[]
  snapshotStatus: SnapshotStatus
  snapshotAt: number | null
  snapshotRefreshing: boolean
  streamOpen: boolean
  refreshAlerts: (() => void) | null
  acknowledge: ((alert: Alert) => Promise<void>) | null
  acknowledgements: ReadonlyMap<string, AckState>
  /** Error events received while the AlertsPage was closed (badge count). */
  unreadErrorCount: number
  /** Current dead-letter queue size (badge fallback count). */
  deadLetterCount: number
  /** True while AlertsPage is mounted — events arriving are "being seen". */
  viewing: boolean
  soundEnabled: boolean
  /** Warning-level (4–7) events get their own audible layer. */
  warningSoundEnabled: boolean
  notificationsEnabled: boolean
  /** Merge a flushed batch of events (called once per rAF by the provider). */
  pushEvents: (batch: LogEvent[]) => void
  /** Replace the active rule-alert set (GET /alerts hydration). */
  setRuleAlerts: (alerts: Alert[], events?: AlertEvent[]) => void
  /** Apply one stream lifecycle event (fired/acked/cleared). */
  applyAlertEvent: (ev: AlertEvent) => void
  setDeadLetterCount: (count: number) => void
  /** AlertsPage mount/unmount; opening the page marks unread as seen. */
  setViewing: (viewing: boolean) => void
  toggleSound: () => void
  toggleWarningSound: () => void
  toggleNotifications: () => Promise<void>
  /** Drop per-instance transient data (provider instance-switch hygiene). */
  resetTransient: () => void
}

export const useAlertStore = create<AlertState>((set, get) => ({
  ...emptySession,
  events: [],
  ruleAlerts: [],
  unreadErrorCount: 0,
  deadLetterCount: 0,
  viewing: false,
  // Prefs read once at store creation.
  soundEnabled: readPref(SOUND_KEY),
  warningSoundEnabled: readPref(WARN_SOUND_KEY),
  notificationsEnabled: readPref(NOTIF_KEY),

  pushEvents: (batch) => {
    if (batch.length === 0) return
    set((state) => {
      // The freshly arrived batch goes in front of the previous buffer,
      // capped at MAX_ALERT_EVENTS.
      const merged = [...batch, ...state.events]
      const events = merged.length > MAX_ALERT_EVENTS ? merged.slice(0, MAX_ALERT_EVENTS) : merged
      const newErrors = batch.filter((evt) => evt.level >= 8).length
      const unreadErrorCount =
        newErrors > 0 && !state.viewing
          ? state.unreadErrorCount + newErrors
          : state.unreadErrorCount
      return { events, unreadErrorCount }
    })
  },

  setRuleAlerts: (alerts, events = []) => {
    set((state) => ({
      ...withRows(reconcileAlerts(state.ruleAlerts, events, alerts), state.acknowledgements),
      snapshotStatus: 'ready',
      snapshotAt: Date.now(),
      snapshotRefreshing: false,
    }))
  },

  applyAlertEvent: (event) => {
    set((state) => withRows(reconcileAlerts(state.ruleAlerts, [event]), state.acknowledgements))
  },

  setDeadLetterCount: (count) => {
    if (get().deadLetterCount === count) return
    set({ deadLetterCount: count })
  },

  setViewing: (viewing) => {
    // Arriving on the alerts page = the unread backlog is now seen.
    set(viewing ? { viewing: true, unreadErrorCount: 0 } : { viewing })
  },

  toggleSound: () => {
    const next = !get().soundEnabled
    set({ soundEnabled: next })
    writePref(SOUND_KEY, next)
    // Prime the AudioContext inside the click gesture (browser autoplay
    // policy) and play the preview beep.
    if (next) primeAlertAudio()
  },

  toggleWarningSound: () => {
    const next = !get().warningSoundEnabled
    set({ warningSoundEnabled: next })
    writePref(WARN_SOUND_KEY, next)
    if (next) primeAlertAudio()
  },

  toggleNotifications: async () => {
    const next = !get().notificationsEnabled
    set({ notificationsEnabled: next })
    writePref(NOTIF_KEY, next)
    if (next && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        await Notification.requestPermission()
      } catch {
        // requestPermission rejected — preference stored; notifications
        // skipped while permission is not 'granted'.
      }
    }
  },

  resetTransient: () => {
    set({ ...emptySession, events: [], ruleAlerts: [], unreadErrorCount: 0, deadLetterCount: 0 })
  },
}))
