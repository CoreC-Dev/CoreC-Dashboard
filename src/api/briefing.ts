/** Fixed, read-only REST collection. No streams, pagination loops, raw config, or write calls. */
import { z } from 'zod'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { ApiError, apiRequest } from '@/api/client'
import {
  type BriefingBatch,
  type BriefingObservation,
  briefingSubject,
  retainBriefingRecords,
} from '@/lib/briefingRecords'
import { tagKey } from '@/lib/tagExplorer'
import { type AiTaskRequest, aiTaskRequestSchema } from '@/types/aiTask'
import {
  type AlertsResponse,
  alertsResponseSchema,
  configAuditResponseSchema,
  writeHistoryResponseSchema,
} from '@/types/api'
import { BRIEFING_SOURCE_LIMIT, type BriefingSnapshot, type BriefingSource } from '@/types/briefing'

const deadLettersSchema = z.object({
  failed_writes: z.array(
    z.object({
      command: z.object({ driver: z.string(), device: z.string().optional(), tag: z.string() }),
      error: z.string(),
      failed_at: z.string(),
      attempts: z.number(),
      transport: z.string().optional(),
    }),
  ),
})

interface Source {
  source: BriefingSource
  path: string
  project: (raw: unknown) => Omit<BriefingBatch, 'source'>
}

function bounded(item: BriefingObservation): BriefingObservation {
  const text = (value: string) => {
    if (value.length <= 240) return value
    item.clipped = true
    return `${value.slice(0, 239)}…`
  }
  if (typeof item.values.keys === 'string') item.values.keys = text(item.values.keys)
  if (item.receipt?.error) item.receipt.error = text(item.receipt.error)
  if (item.receipt?.transport) item.receipt.transport = text(item.receipt.transport)
  return item
}

function alertRecord(
  alert: AlertsResponse['alerts'][number],
  event?: AlertsResponse['history'][number],
): BriefingObservation {
  const { key, rule, driver, tag } = alert
  return {
    identity: JSON.stringify([key, rule, driver, tag]),
    kind: event ? `alert_${event.type}` : 'alert_active',
    at: event ? event.at : alert.last_fired,
    subject: briefingSubject(driver, '', tag),
    values: {
      key,
      rule,
      driver,
      tag,
      ...(event
        ? { event: event.type }
        : {
            first_fired: alert.first_fired,
            last_fired: alert.last_fired,
            lifecycle_count: alert.count,
            acked_at_capture: alert.acked,
            quality: alert.quality,
          }),
    },
  }
}

/** Free-form errors and transport names can identify the device or caller. */
function point(
  { driver, device = '', tag }: { driver: string; device?: string; tag: string },
  error?: string,
  transport?: string,
) {
  return {
    identity: tagKey({ driver, device, tag }),
    subject: briefingSubject(driver, device, tag),
    receipt: { driver, device, tag, ...(error && { error }), ...(transport && { transport }) },
  }
}

function sources(since: string): Source[] {
  return [
    {
      source: 'alerts',
      path: '/alerts',
      project: (raw) => {
        const { alerts, history, active_count, acked_count } = alertsResponseSchema.parse(raw)
        return {
          registry_partial:
            active_count !== alerts.length ||
            acked_count !== alerts.filter((alert) => alert.acked).length ||
            new Set(alerts.map((alert) => alert.key)).size !== alerts.length,
          observations: [
            ...alerts.map((alert) => alertRecord(alert)),
            ...history.map((event) => alertRecord(event.alert, event)),
          ],
        }
      },
    },
    {
      source: 'write_history',
      path: `/write/history?${new URLSearchParams({ since, limit: String(BRIEFING_SOURCE_LIMIT) })}`,
      project: (raw) => {
        const { writes, has_more, total, limit } = writeHistoryResponseSchema.parse(raw)
        return {
          has_more,
          total,
          page_limit: limit,
          observations: writes.map((write) =>
            bounded({
              ...point(write, write.error),
              kind: 'write',
              at: write.timestamp,
              values: {
                success: write.success,
                ...(write.outcome_unknown ? { outcome_unknown: true } : {}),
                source: write.source,
                ...(write.error ? { has_error: true } : {}),
              },
            }),
          ),
        }
      },
    },
    ...(['engine', 'ingress'] as const).map(
      (queue): Source => ({
        source: `dead_letters_${queue}`,
        path: `/write/failed?source=${queue}`,
        project: (raw) => ({
          observations: deadLettersSchema.parse(raw).failed_writes.map((entry) =>
            bounded({
              ...point(entry.command, entry.error, entry.transport),
              kind: 'dead_letter',
              at: entry.failed_at,
              values: {
                has_error: Boolean(entry.error),
                attempts: entry.attempts,
                queue,
              },
            }),
          ),
        }),
      }),
    ),
    {
      source: 'config_audit',
      path: '/configs/audit',
      project: (raw) => ({
        observations: configAuditResponseSchema.parse(raw).changes.map((change) =>
          bounded({
            kind: 'config_change',
            at: change.at,
            identity: 'configuration',
            subject: 'configuration',
            ...(change.keys && change.keys.length > 20 && { clipped: true }),
            values: { action: change.action, keys: (change.keys ?? []).slice(0, 20).join(', ') },
          }),
        ),
      }),
    },
  ]
}

export function checkBriefingScope(request: AiTaskRequest, generation: number) {
  const active = getActiveConnection()
  if (
    active?.instanceId !== request.instanceId ||
    active.baseUrl !== request.connectionId ||
    generation !== getConnectionGeneration()
  ) {
    throw new Error('briefing connection changed; start a new recap')
  }
  const parsed = aiTaskRequestSchema.parse(request)
  if (parsed.kind !== 'briefing' || parsed.target.name !== 'all' || !parsed.window) {
    throw new Error('an instance-wide briefing window is required')
  }
  return parsed.window
}

export async function collectBriefingEvidence(
  request: AiTaskRequest,
  { signal }: { signal: AbortSignal },
): Promise<BriefingSnapshot> {
  signal.throwIfAborted()
  const generation = getConnectionGeneration()
  const window = checkBriefingScope(request, generation)
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 10_000)
  const abort = () => timeout.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })

  try {
    const batches = await Promise.all(
      sources(window.since).map(async ({ source, path, project }): Promise<BriefingBatch> => {
        signal.throwIfAborted()
        checkBriefingScope(request, generation)
        try {
          const raw = await apiRequest<unknown>(path, { signal: timeout.signal })
          return { source, ...project(raw) }
        } catch (error) {
          signal.throwIfAborted()
          const reason = timeout.signal.aborted
            ? 'timeout'
            : error instanceof ApiError
              ? `HTTP ${error.status}`
              : 'invalid'
          return { source, observations: [], reason }
        }
      }),
    )
    signal.throwIfAborted()
    checkBriefingScope(request, generation)
    return {
      generation,
      captured_at: new Date().toISOString(),
      window,
      ...retainBriefingRecords(batches, window),
      complete: false,
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}
