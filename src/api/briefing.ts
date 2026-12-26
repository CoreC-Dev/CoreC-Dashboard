/** Fixed, read-only REST collection. No streams, pagination loops, raw config, or write calls. */
import { z } from 'zod'
import { getActiveConnection } from '@/api/activeConnection'
import { ApiError, apiRequest } from '@/api/client'
import { type AiTaskRequest, aiTaskRequestSchema } from '@/types/aiTask'
import {
  alertsResponseSchema,
  configAuditResponseSchema,
  writeHistoryResponseSchema,
} from '@/types/api'
import {
  BRIEFING_EVIDENCE_BYTES,
  BRIEFING_EVIDENCE_LIMIT,
  BRIEFING_SOURCE_LIMIT,
  type BriefingCoverage,
  type BriefingEvidence,
  type BriefingSnapshot,
  type BriefingSource,
} from '@/types/briefing'

const deadLettersSchema = z.object({
  failed_writes: z.array(
    z.object({
      command: z.object({ driver: z.string(), tag: z.string() }),
      error: z.string(),
      failed_at: z.string(),
      attempts: z.number(),
      transport: z.string().optional(),
    }),
  ),
})

const text = (value: string) => value.slice(0, 240)

type Observation = Omit<BriefingEvidence, 'id' | 'source'>
interface Source {
  source: BriefingSource
  path: string
  project: (raw: unknown) => Observation[]
}

function sources(since: string): Source[] {
  return [
    {
      source: 'alerts',
      path: '/alerts',
      project: (raw) => {
        const data = alertsResponseSchema.parse(raw)
        return [
          ...data.history.map(
            (event): Observation => ({
              kind: `alert_${event.type}`,
              at: event.at,
              subject: text(`${event.alert.driver}/${event.alert.tag}`),
              values: {
                rule: text(event.alert.rule),
                driver: text(event.alert.driver),
                tag: text(event.alert.tag),
                event: event.type,
              },
            }),
          ),
          ...data.alerts.map(
            (alert): Observation => ({
              kind: 'alert_active',
              at: alert.last_fired,
              subject: text(`${alert.driver}/${alert.tag}`),
              values: {
                rule: text(alert.rule),
                driver: text(alert.driver),
                tag: text(alert.tag),
                count: alert.count,
                acked_at_capture: alert.acked,
              },
            }),
          ),
        ]
      },
    },
    {
      source: 'write_history',
      path: `/write/history?${new URLSearchParams({ since, limit: String(BRIEFING_SOURCE_LIMIT) })}`,
      project: (raw) =>
        writeHistoryResponseSchema.parse(raw).writes.map((write) => ({
          kind: 'write',
          at: write.timestamp,
          subject: text(`${write.driver}/${write.tag}`),
          values: {
            driver: text(write.driver),
            tag: text(write.tag),
            success: write.success,
            ...(write.outcome_unknown ? { outcome_unknown: true } : {}),
            source: write.source,
            ...(write.error ? { error: text(write.error) } : {}),
          },
        })),
    },
    ...(['engine', 'ingress'] as const).map(
      (queue): Source => ({
        source: `dead_letters_${queue}`,
        path: `/write/failed?source=${queue}`,
        project: (raw) =>
          deadLettersSchema.parse(raw).failed_writes.map((entry) => ({
            kind: 'dead_letter',
            at: entry.failed_at,
            subject: text(`${entry.command.driver}/${entry.command.tag}`),
            values: {
              driver: text(entry.command.driver),
              tag: text(entry.command.tag),
              error: text(entry.error),
              attempts: entry.attempts,
              queue,
              ...(entry.transport ? { transport: text(entry.transport) } : {}),
            },
          })),
      }),
    ),
    {
      source: 'config_audit',
      path: '/configs/audit',
      project: (raw) =>
        configAuditResponseSchema.parse(raw).changes.map((change) => ({
          kind: 'config_change',
          at: change.at,
          subject: 'configuration',
          values: {
            action: change.action,
            keys: text((change.keys ?? []).slice(0, 20).join(', ')),
          },
        })),
    },
  ]
}

function requireConnection(request: AiTaskRequest): void {
  const active = getActiveConnection()
  if (active?.instanceId !== request.instanceId || active.baseUrl !== request.connectionId) {
    throw new Error('briefing connection changed; start a new recap')
  }
}

export async function collectBriefingEvidence(
  request: AiTaskRequest,
  { signal }: { signal: AbortSignal },
): Promise<BriefingSnapshot> {
  const parsed = aiTaskRequestSchema.parse(request)
  if (parsed.kind !== 'briefing' || !parsed.window) throw new Error('a briefing window is required')
  signal.throwIfAborted()
  requireConnection(parsed)
  const window = parsed.window
  const since = Date.parse(window.since)
  const until = Date.parse(window.until)
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), 10_000)
  const abort = () => timeout.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  const combined = timeout.signal

  try {
    const collected = await Promise.all(
      sources(window.since).map(async (source) => {
        const coverage: BriefingCoverage = {
          source: source.source,
          available: true,
          received: 0,
          in_window: 0,
          included: 0,
          limit: BRIEFING_SOURCE_LIMIT,
          capped: false,
          invalid_timestamps: 0,
          history_bounded: true,
        }
        try {
          const observations = source.project(
            await apiRequest<unknown>(source.path, { signal: combined }),
          )
          coverage.received = observations.length
          const inWindow = observations
            .filter((item) => {
              const at = Date.parse(item.at)
              if (!Number.isFinite(at)) coverage.invalid_timestamps++
              return at >= since && at <= until
            })
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
          coverage.in_window = inWindow.length
          // A full write page may hide earlier rows even when all returned rows fit the window.
          coverage.capped =
            inWindow.length > BRIEFING_SOURCE_LIMIT ||
            (source.source === 'write_history' && observations.length >= BRIEFING_SOURCE_LIMIT)
          const evidence = inWindow.slice(0, BRIEFING_SOURCE_LIMIT).map((item, index) => ({
            ...item,
            id: `${source.source}:${index + 1}`,
            source: source.source,
          }))
          return { coverage, evidence }
        } catch (error) {
          signal.throwIfAborted()
          coverage.available = false
          coverage.reason = timeout.signal.aborted
            ? 'timeout'
            : error instanceof ApiError
              ? `HTTP ${error.status}`
              : 'invalid response or request failed'
          return { coverage, evidence: [] as BriefingEvidence[] }
        }
      }),
    )
    signal.throwIfAborted()
    requireConnection(parsed)
    const candidates = collected
      .flatMap((item) => item.evidence)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    const evidence: BriefingEvidence[] = []
    let bytes = 2
    for (const item of candidates) {
      const size = new TextEncoder().encode(JSON.stringify(item)).byteLength + 1
      if (evidence.length >= BRIEFING_EVIDENCE_LIMIT || bytes + size > BRIEFING_EVIDENCE_BYTES)
        break
      evidence.push(item)
      bytes += size
    }
    const coverage = collected.map((item) => ({
      ...item.coverage,
      included: evidence.filter((entry) => entry.source === item.coverage.source).length,
      capped:
        item.coverage.capped ||
        evidence.filter((entry) => entry.source === item.coverage.source).length <
          item.evidence.length,
    }))
    return {
      captured_at: new Date().toISOString(),
      window,
      evidence,
      coverage,
      complete: false,
      truncated: coverage.some((item) => item.capped || item.invalid_timestamps > 0),
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}
