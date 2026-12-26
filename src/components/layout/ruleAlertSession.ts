import { ApiError } from '@/api/client'
import { ackAlert, getAlerts } from '@/api/endpoints'
import { CoreCWebSocket, makeStreamId, useWsStatusStore } from '@/api/hooks'
import { completeSnapshot, validAlert } from '@/lib/ruleAlerts'
import { type AckState, alertId, useAlertStore } from '@/stores/alertStore'
import { alertEventSchema } from '@/types/api'
import type { Alert, AlertEvent } from '@/types/models'

const POLL_MS = 15_000
const TIMEOUT_MS = 12_000
const state = useAlertStore.getState
const update = useAlertStore.setState

/** A single connection generation owns both transports and all ack receipts. */
export function startRuleAlerts(isCurrent: () => boolean, notify: (alert: Alert) => void) {
  const streamId = makeStreamId('alerts')
  const status = useWsStatusStore.getState()
  const sink = status.registerStream(streamId)
  let pending: { controller: AbortController; events: AlertEvent[] } | null = null
  let timeout: ReturnType<typeof setTimeout>
  let recovery: ReturnType<typeof setTimeout> | undefined
  const cleared = new Set<string>()

  function cancel() {
    clearTimeout(timeout)
    pending?.controller.abort()
    pending = null
  }

  function forbidden() {
    cancel()
    cleared.clear()
    update({
      snapshotStatus: 'forbidden',
      snapshotAt: null,
      snapshotRefreshing: false,
      ruleAlerts: [],
      acknowledgements: new Map(),
    })
  }

  async function refresh() {
    if (!isCurrent()) return
    clearTimeout(recovery)
    recovery = undefined
    cancel()
    const request = { controller: new AbortController(), events: [] as AlertEvent[] }
    pending = request
    update({
      snapshotRefreshing: true,
      snapshotStatus: state().snapshotStatus === 'waiting' ? 'loading' : state().snapshotStatus,
    })
    timeout = setTimeout(() => {
      if (!isCurrent() || pending !== request) return
      cancel()
      update({ snapshotStatus: 'error', snapshotRefreshing: false })
    }, TIMEOUT_MS)
    try {
      const response = await getAlerts({ signal: request.controller.signal })
      if (!isCurrent() || pending !== request) return
      if (!completeSnapshot(response)) throw new Error('Incomplete alert snapshot')
      // A clear during this request is replayed below. An incarnation
      // already cleared *before* the request signals a stale response.
      const clearing = new Set(
        request.events.filter((e) => e.type === 'cleared').map((e) => alertId(e.alert)),
      )
      if (response.alerts.some((row) => cleared.has(alertId(row)) && !clearing.has(alertId(row)))) {
        throw new Error('Stale alert snapshot')
      }
      state().setRuleAlerts(response.alerts, request.events)
    } catch (error) {
      if (!isCurrent() || pending !== request) return
      const code = error instanceof ApiError ? error.status : null
      if (code === 401 || code === 403) return forbidden()
      update({
        snapshotStatus: code === 501 || code === 404 ? 'unsupported' : 'error',
        snapshotRefreshing: false,
      })
    } finally {
      if (pending === request) {
        clearTimeout(timeout)
        pending = null
      }
    }
  }

  function gap() {
    if (state().snapshotStatus === 'forbidden' || recovery !== undefined) return
    cancel()
    update({ snapshotStatus: 'stale', snapshotRefreshing: false })
    recovery = setTimeout(refresh, 500)
  }

  function receive(event: AlertEvent) {
    const id = alertId(event.alert)
    if (cleared.has(id)) return
    if (event.type === 'cleared') {
      cleared.add(id)
      if (cleared.size > 1000) cleared.delete(cleared.values().next().value ?? '')
    }
    pending?.events.push(event)
    state().applyAlertEvent(event)
  }

  async function acknowledge(alert: Alert) {
    const id = alertId(alert)
    const active = () =>
      isCurrent() && state().ruleAlerts.some((a) => !a.acked && alertId(a) === id)
    if (
      !active() ||
      state().snapshotStatus !== 'ready' ||
      state().acknowledgements.get(id) === 'pending'
    )
      return
    const mark = (result: AckState) =>
      update({ acknowledgements: new Map(state().acknowledgements).set(id, result) })
    mark('pending')
    try {
      await ackAlert(alert.key)
      if (!active()) return
      // A 204 has no server timestamp. Only the server event or snapshot can supply one.
      receive({ type: 'acked', alert: { ...alert, acked: true, acked_at: undefined }, at: '' })
    } catch (error) {
      if (!active()) return
      if (error instanceof ApiError && (error.status === 401 || error.status === 403))
        return forbidden()
      const missing = error instanceof ApiError && error.status === 404
      mark(missing ? 'missing' : 'failed')
      if (missing) gap()
    }
  }

  update({ refreshAlerts: refresh, acknowledge })
  void refresh()
  const socket = new CoreCWebSocket<unknown>(
    '/alerts/stream',
    {},
    (frame) => {
      if (!isCurrent() || state().snapshotStatus === 'forbidden') return
      const parsed = alertEventSchema.safeParse(frame)
      if (
        !parsed.success ||
        !validAlert(parsed.data.alert) ||
        !Number.isFinite(Date.parse(parsed.data.at)) ||
        (parsed.data.type === 'acked' && !parsed.data.alert.acked)
      )
        return gap()
      status.touchStream(streamId)
      const event = parsed.data
      receive(event)
      if (event.type === 'fired' && !cleared.has(alertId(event.alert))) notify(event.alert)
    },
    (next) => {
      if (!isCurrent()) return
      sink(next)
      const wasOpen = state().streamOpen
      update({ streamOpen: next === 'open' })
      if (state().snapshotStatus === 'forbidden') return
      if (next === 'open') {
        if (state().snapshotStatus === 'ready') update({ snapshotStatus: 'stale' })
        void refresh()
      } else if (wasOpen) gap()
    },
    (dropped) => {
      if (!isCurrent()) return
      status.reportDropped(streamId, dropped)
      gap()
    },
  )
  status.attachReconnect(streamId, () => {
    if (isCurrent()) socket.reconnect()
  })

  // Repeated fires update counts without a stream event. Poll even on a healthy socket.
  const poll = () => {
    if (!isCurrent()) return
    const { snapshotAt, snapshotStatus } = state()
    if (snapshotStatus === 'unsupported' || snapshotStatus === 'forbidden') return
    if (snapshotAt && Date.now() - snapshotAt >= POLL_MS * 2) update({ snapshotStatus: 'stale' })
    if (!pending && recovery === undefined) void refresh()
  }
  const interval = setInterval(poll, POLL_MS)
  const resume = () => {
    if (!document.hidden) poll()
  }
  document.addEventListener('visibilitychange', resume)
  window.addEventListener('online', poll)
  return () => {
    cancel()
    clearInterval(interval)
    clearTimeout(recovery)
    document.removeEventListener('visibilitychange', resume)
    window.removeEventListener('online', poll)
    socket.destroy()
    status.unregisterStream(streamId)
  }
}
