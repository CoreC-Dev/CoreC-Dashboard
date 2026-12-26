import type { AlertsResponse } from '@/types/api'
import type { Alert, AlertEvent } from '@/types/models'

// The registry uses Go timestamps. Two lifecycles of the same key can start
// within one millisecond; retain the fractional part beyond Date precision.
function compareTime(a: string, b: string): number {
  if (a === b) return 0
  const fraction = (value: string) => (value.match(/\.(\d+)/)?.[1] ?? '').padEnd(9, '0')
  return Date.parse(a) - Date.parse(b) || fraction(a).localeCompare(fraction(b))
}

export function validAlert(alert: Alert): boolean {
  return (
    alert.key.length > 0 &&
    Number.isFinite(Date.parse(alert.first_fired)) &&
    Number.isFinite(Date.parse(alert.last_fired)) &&
    Number.isSafeInteger(alert.count) &&
    alert.count >= 0
  )
}

export function completeSnapshot(response: AlertsResponse): boolean {
  const { alerts } = response
  return (
    alerts.length === response.active_count &&
    alerts.filter((a) => a.acked).length === response.acked_count &&
    new Set(alerts.map((a) => a.key)).size === alerts.length &&
    alerts.every((a) => validAlert(a) && a.count > 0)
  )
}

/** Counts and acknowledgements are monotone only within one active lifecycle. */
function mergeAlert(current: Alert | undefined, incoming: Alert): Alert {
  if (!current) return incoming
  const order = compareTime(current.first_fired, incoming.first_fired)
  if (order !== 0) return order > 0 ? current : incoming
  const latest = current.count > incoming.count ? current : incoming
  const ack = incoming.acked ? incoming : current
  return ack.acked ? { ...latest, acked: true, acked_at: ack.acked_at } : latest
}

function applyEvent(byKey: Map<string, Alert>, event: AlertEvent) {
  const { alert, type } = event
  const current = byKey.get(alert.key)
  if (type === 'cleared') {
    if (current && compareTime(current.first_fired, alert.first_fired) <= 0) byKey.delete(alert.key)
    return
  }
  // A first fire can be published before the server increments its counter.
  const next =
    type === 'fired' && alert.count === 0
      ? { ...alert, count: 1, last_fired: alert.first_fired }
      : alert
  byKey.set(alert.key, mergeAlert(current, next))
}

/** Only a complete snapshot can remove rows by absence. Replay all changes
 * received since its request began, including local acknowledgement receipts. */
export function reconcileAlerts(
  current: Alert[],
  events: AlertEvent[],
  snapshot?: Alert[],
): Alert[] {
  const prior = new Map(current.map((a) => [a.key, a]))
  const result = snapshot
    ? new Map(snapshot.map((a) => [a.key, mergeAlert(prior.get(a.key), a)]))
    : prior
  for (const event of events) applyEvent(result, event)
  return Array.from(result.values()).sort((a, b) => compareTime(a.first_fired, b.first_fired))
}
