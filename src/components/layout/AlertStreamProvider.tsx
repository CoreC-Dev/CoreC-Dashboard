import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'
import {
  type ActiveConnection,
  getActiveConnection,
  getConnectionGeneration,
} from '@/api/activeConnection'
import { CoreCWebSocket, makeStreamId, useDeadLetters, useWsStatusStore } from '@/api/hooks'
import { startRuleAlerts } from '@/components/layout/ruleAlertSession'
import { playAlertBeep, playWarningBeep } from '@/lib/alertAudio'
import { validWriteQueue } from '@/lib/writeQueue'
import { useAlertStore } from '@/stores/alertStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { logEventSchema } from '@/types/api'
import type { LogEvent } from '@/types/models'

function showNotification(title: string, body: string) {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      new Notification(title, { body })
    }
  } catch {
    // Notifications can be blocked independently of the live feed.
  }
}

function startLogs(isCurrent: () => boolean, notify: (body: string) => void) {
  const streamId = makeStreamId('logs')
  const status = useWsStatusStore.getState()
  const sink = status.registerStream(streamId)
  const pending: LogEvent[] = []
  let rafId: number | null = null
  const flush = () => {
    rafId = null
    if (!isCurrent()) return
    const batch = pending.splice(0)
    useAlertStore.getState().pushEvents(batch)
    const { soundEnabled, warningSoundEnabled, notificationsEnabled } = useAlertStore.getState()
    for (const event of batch) {
      if (event.level >= 8) {
        if (soundEnabled) playAlertBeep()
        if (notificationsEnabled) notify(`${event.type || 'ERROR'}: ${event.payload.slice(0, 120)}`)
      } else if (warningSoundEnabled) playWarningBeep()
    }
  }
  const socket = new CoreCWebSocket<unknown>(
    '/logs',
    {},
    (frame) => {
      if (!isCurrent()) return
      const parsed = logEventSchema.safeParse(frame)
      if (!parsed.success) return
      status.touchStream(streamId)
      if (parsed.data.level >= 4) {
        pending.push(parsed.data)
        if (rafId === null) rafId = requestAnimationFrame(flush)
      }
    },
    sink,
    (dropped) => status.reportDropped(streamId, dropped),
  )
  status.attachReconnect(streamId, () => {
    if (isCurrent()) socket.reconnect()
  })
  return () => {
    socket.destroy()
    status.unregisterStream(streamId)
    if (rafId !== null) cancelAnimationFrame(rafId)
  }
}

/** One log feed and one rule registry per instance, shared across routes. */
export const AlertStreamProvider: React.FC = () => {
  const { t } = useTranslation()
  const tRef = useRef(t)
  tRef.current = t
  const { id } = useParams<{ id: string }>()
  const { data, isSuccess, isPaused } = useDeadLetters()
  const badgeCount = isSuccess && !isPaused && validWriteQueue(data) ? data.failed_writes.length : 0
  const countRef = useRef(badgeCount)
  countRef.current = badgeCount

  useLayoutEffect(() => {
    let release: (() => void) | undefined
    let generation: number | undefined
    let owner: ActiveConnection | null = null
    let disposed = false
    const notify = (body: string) =>
      showNotification(tRef.current('alerts.notificationTitle'), body)

    // The active singleton can be assigned after mount. Never send an
    // unbound GET or subscribe against a previous route's target.
    const sync = () => {
      if (disposed) return
      const active = getActiveConnection()
      const next = id && active?.instanceId === id ? getConnectionGeneration() : undefined
      if (generation === next) return
      release?.()
      release = undefined
      generation = next
      if (
        !active ||
        (owner &&
          owner.instanceId === active.instanceId &&
          owner.baseUrl === active.baseUrl &&
          owner.useProxy === active.useProxy &&
          owner.secret === active.secret)
      ) {
        // The gate keeps this instance mounted during a failed probe.
        useAlertStore.setState({
          snapshotStatus: 'stale',
          streamOpen: false,
          snapshotRefreshing: false,
          refreshAlerts: null,
          acknowledge: null,
          acknowledgements: new Map(),
        })
      } else {
        useAlertStore.getState().resetTransient()
      }
      if (next === undefined) return
      owner = active
      const current = () => !disposed && generation === next && getConnectionGeneration() === next
      useAlertStore.getState().setDeadLetterCount(countRef.current)
      const stopLogs = startLogs(current, notify)
      const stopRegistry = startRuleAlerts(current, (alert) => {
        const { soundEnabled, notificationsEnabled } = useAlertStore.getState()
        if (soundEnabled) playAlertBeep()
        if (notificationsEnabled)
          notify(`${alert.rule}: ${alert.driver}/${alert.tag} = ${String(alert.value ?? '')}`)
      })
      release = () => {
        stopRegistry()
        stopLogs()
      }
    }
    const unsubscribe = useConnectionStore.subscribe(sync)
    sync()
    queueMicrotask(sync)
    return () => {
      disposed = true
      unsubscribe()
      release?.()
      useAlertStore.getState().resetTransient()
    }
  }, [id])

  useEffect(() => {
    if (id && getActiveConnection()?.instanceId === id)
      useAlertStore.getState().setDeadLetterCount(badgeCount)
  }, [badgeCount, id])
  return null
}
