import { z } from 'zod'
import { ApiError, apiRequestFor } from '@/api/client'
import type { CoreCInstance } from '@/types/models'

export type ProbeTarget = Pick<CoreCInstance, 'baseUrl' | 'secret' | 'useProxy'>
export type ProbeErrorKind = 'unauthorized' | 'unavailable' | 'unreachable' | 'timeout'
type Info = NonNullable<CoreCInstance['lastKnownInfo']>
export type ConnectionTestResult = { ok: true; info: Info } | { ok: false; kind: ProbeErrorKind }
export const PROBE_INTERVAL_MS = 15_000

// Retain only counters and display identities. /stats can also contain
// endpoints, server error text and delivery details, none needed on home.
const component = z.object({ name: z.string(), type: z.string(), state: z.number() })
const driver = component.extend({
  tag_count: z.number(),
  read_count: z.number(),
  error_count: z.number(),
})
const transport = component.extend({
  published: z.number(),
  received: z.number(),
  failed: z.number(),
})
const statsSchema = z
  .object({
    status: z.string().optional(),
    offline_buffer: z.object({ state: z.string() }).nullish(),
    drivers: z.number().optional(),
    transports: z.number().optional(),
    rules: z.number().optional(),
    total_read: z.number().optional(),
    total_publish: z.number().optional(),
    total_errors: z.number().optional(),
    total_dropped: z.number().optional(),
    points_per_sec: z.number().optional(),
    driver_stats: z.record(z.string(), driver).optional().catch(undefined),
    transport_stats: z.record(z.string(), transport).optional().catch(undefined),
  })
  .refine(
    (s) => s.drivers !== undefined || ['running', 'suspended', 'stopped'].includes(s.status ?? ''),
  )
const versionSchema = z.object({ name: z.string().optional(), version: z.string().optional() })

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

function failureKind(error: unknown): ProbeErrorKind {
  if (isUnauthorized(error)) return 'unauthorized'
  if (error instanceof ApiError || error instanceof SyntaxError) return 'unavailable'
  if (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError')
    return 'timeout'
  return 'unreachable'
}

// Also bound an implementation that ignores abort or stalls reading the body.
function bounded<T>(value: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([
    value,
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }),
  ])
}

async function readiness(target: ProbeTarget, signal: AbortSignal): Promise<Info['readiness']> {
  try {
    const result = await apiRequestFor<{ status: string }>(target, '/healthz/ready', {
      signal,
      cache: 'no-store',
    })
    return result?.status === 'ready' ? 'ready' : 'unknown'
  } catch (error) {
    if (error instanceof ApiError && error.status === 503) {
      try {
        if (JSON.parse(error.body)?.status === 'not_ready') return 'not_ready'
      } catch {
        /* A proxy error page is not a CoreC readiness verdict. */
      }
    }
    return 'unknown'
  }
}

/** Only the authenticated /stats verdict gates entry. Public endpoints are
 * independent, bounded enrichment; neither proves a working realtime stream. */
export async function probeConnection(
  target: ProbeTarget,
  parent: AbortSignal,
  includeVersion = false,
): Promise<ConnectionTestResult> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (parent.aborted) return { ok: false, kind: 'timeout' }
  parent.addEventListener('abort', abort, { once: true })
  const { signal } = controller
  const timer = setTimeout(abort, 8000)
  const optional = new AbortController()
  const cancelOptional = () => optional.abort()
  signal.addEventListener('abort', cancelOptional, { once: true })
  const optionalTimer = setTimeout(cancelOptional, 1500)
  try {
    const required = bounded(apiRequestFor(target, '/stats', { signal, cache: 'no-store' }), signal)
    const publicTarget = { ...target, secret: '' }
    const extras = Promise.all([
      bounded(readiness(publicTarget, optional.signal), optional.signal).catch(
        () => 'unknown' as const,
      ),
      includeVersion
        ? bounded(
            apiRequestFor(publicTarget, '/', { signal: optional.signal, cache: 'no-store' }),
            optional.signal,
          )
            .then((raw) => versionSchema.parse(raw))
            .catch(() => undefined)
        : undefined,
    ])
    const parsed = statsSchema.safeParse(await required)
    if (signal.aborted) return { ok: false, kind: 'timeout' }
    if (!parsed.success) return { ok: false, kind: 'unavailable' }
    const { status, offline_buffer, ...stats } = parsed.data
    const [ready, version] = await extras
    const info: Info = { ...version, status, readiness: ready }
    const buffer = offline_buffer?.state
    if (buffer === 'unavailable' || buffer === 'degraded') info.buffer = buffer
    if (stats.drivers !== undefined && stats.transports !== undefined) {
      info.stats = { ...stats, drivers: stats.drivers, transports: stats.transports }
    }
    return { ok: true, info }
  } catch (error) {
    return { ok: false, kind: failureKind(error) }
  } finally {
    parent.removeEventListener('abort', abort)
    clearTimeout(timer)
    clearTimeout(optionalTimer)
    cancelOptional()
  }
}
