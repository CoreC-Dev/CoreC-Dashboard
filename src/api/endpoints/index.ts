import { ApiError, apiRequest, extractApiError } from '@/api/client'
import { matchHeader, readConfigReceipt } from '@/api/endpoints/configDocument'
import {
  type AlertsResponse,
  alertsResponseSchema,
  type ConfigBackupCreateResult,
  type ConfigBackupRestoreResult,
  type ConfigBackupsResponse,
  type ConfigProjection,
  type ConfigSummaryResponse,
  configBackupsResponseSchema,
  configProjectionSchema,
  createdBackupSchema,
  type DeadLetterResponse,
  type DriversListResponse,
  type DriverTagsResponse,
  type DriverTestRequest,
  type DriverTestResult,
  driverTestResponseSchema,
  type GlobalTagsResponse,
  type HealthzReadyResult,
  healthzLiveResponseSchema,
  healthzNotReadyResponseSchema,
  healthzReadyResponseSchema,
  type PreviewDataPointInput,
  previewDataPointSchema,
  type RulesListResponse,
  type RulesPreviewResult,
  rulesPreviewResponseSchema,
  type ServerInfoResponse,
  type StatsResponse,
  type TransportsListResponse,
  type VersionResponse,
  versionResponseSchema,
  type WriteHistoryResponse,
  writeHistoryResponseSchema,
} from '@/types/api'
import type { ConfigReceipt, ConfigRestore } from '@/types/configDocument'
import { type DiagnosticsSnapshot, diagnosticsSnapshotSchema } from '@/types/diagnostics'
import type { DriverStatus, TransportStatus } from '@/types/models'
import { rulePreviewBatchResponseSchema } from '@/types/ruleCases'
import {
  transportStatsSchema,
  transportStatusSchema,
  transportsListSchema,
  transportTestSchema,
} from '@/types/transport'

// Public endpoints
export const getServerInfo = (options?: { signal?: AbortSignal }) =>
  apiRequest<ServerInfoResponse>('/', options)

export {
  getConfigsRaw,
  patchConfigs,
  persistConfig,
  updateConfigs,
  validateConfigs,
} from '@/api/endpoints/configDocument'
export type { ValidateConfigResponse } from '@/types/configDocument'

export const getConfigs = () => apiRequest<ConfigSummaryResponse>('/configs')

// The assistant reads only this secret-free projection, never the raw YAML.
export const getConfigProjection = async (params?: {
  scope?: 'all' | 'global' | 'drivers' | 'transports' | 'rules'
  name?: string
}): Promise<ConfigProjection> => {
  const query = new URLSearchParams()
  if (params?.scope) query.set('scope', params.scope)
  if (params?.name) query.set('name', params.name)
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  const raw = await apiRequest<unknown>(`/configs/projection${suffix}`)
  return configProjectionSchema.parse(raw)
}

// Server-side config backups (hub/route/configs_backups.go): before a file
// overwrite, CoreC attempts to snapshot the previous file (bounded retention).
// The list endpoint returns metadata only; the content endpoint mirrors
// GET /configs/raw's posture — the backup YAML carries the same plaintext
// secrets and is reachable only through this authed path.

/** GET /configs/backups — metadata of the retained backups, newest first. */
export const getConfigBackups = async (): Promise<ConfigBackupsResponse> =>
  configBackupsResponseSchema.parse(await apiRequest<unknown>('/configs/backups'))

const backupDigest = /^[0-9a-f]{64}$/

/** Keep the reviewed version with the YAML from the very same response. */
export async function getConfigBackupPreview(
  name: string,
): Promise<{ yaml: string; backupSHA256?: string }> {
  let backupSHA256: string | undefined
  const yaml = await apiRequest<unknown>(`/configs/backups/${encodeURIComponent(name)}`, {
    headers: { Accept: 'application/yaml' },
    cache: 'no-store',
    onHeaders: (headers) => {
      const digest = headers.get('X-Backup-SHA256')
      if (digest && backupDigest.test(digest)) backupSHA256 = digest
    },
  })
  if (typeof yaml !== 'string') throw new ApiError(502, 'Expected backup YAML')
  return { yaml, backupSHA256 }
}

/** Read-only diffs can still display backups without a restore proof. */
export const getConfigBackupContent = async (name: string) =>
  (await getConfigBackupPreview(name)).yaml

/**
 * POST /configs/backups — manual snapshot of the CURRENT on-disk config
 * (distinct from the automatic pre-overwrite snapshots every reload takes).
 * 201 → { outcome: 'created', name }. A 404 (no config file on disk yet) or
 * 503 (no persisted config path) is the ANSWER, not a transport error:
 * normalized into { outcome: 'rejected' } with the server message verbatim.
 * Genuine failures (401/timeout/5xx) throw ApiError.
 */
export const createConfigBackup = async (): Promise<ConfigBackupCreateResult> => {
  try {
    const res = await apiRequest<unknown>('/configs/backups', { method: 'POST' })
    const body = createdBackupSchema.parse(res)
    return { outcome: 'created', name: body.name }
  } catch (err: unknown) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 503) && err.body) {
      return {
        outcome: 'rejected',
        status: err.status,
        error: extractApiError(err.body, err.message),
      }
    }
    throw err
  }
}

/**
 * POST /configs/backups/{name}/restore — runs the backup content through
 * the exact PUT /configs reload chain (parse → validate → apply → persist).
 * 204 → { outcome: 'restored' }. A 400 (backup failed validation, nothing
 * applied), 404 (unknown backup name), or 503 (no persisted config path) is
 * the ANSWER, not a transport error: normalized into { outcome: 'rejected' }
 * with the server message verbatim — same family as validateConfigs and
 * postDriverTest. Genuine failures (401/timeout/5xx) throw ApiError.
 */
export const restoreConfigBackup = async ({
  name,
  ifMatch,
  backupSHA256,
}: ConfigRestore): Promise<ConfigBackupRestoreResult> => {
  if (!backupSHA256 || !backupDigest.test(backupSHA256)) {
    throw new ApiError(428, 'Expected one reviewed backup SHA-256')
  }
  try {
    let receipt: ConfigReceipt | undefined
    await apiRequest<void>(`/configs/backups/${encodeURIComponent(name)}/restore?reviewed=1`, {
      method: 'POST',
      headers: { ...matchHeader(ifMatch), 'If-Backup-SHA256': backupSHA256 },
      onHeaders: (headers) => {
        // A 204 alone cannot attest which bytes an intermediary or older server applied.
        if (headers.get('X-Backup-SHA256') !== backupSHA256) return
        const version = headers.get('ETag')
        if (version && version !== ifMatch && /^"[!#-~]+"$/.test(version)) {
          receipt = readConfigReceipt(headers)
        }
      },
    })
    return { outcome: 'restored', receipt, backupSHA256: receipt && backupSHA256 }
  } catch (err: unknown) {
    if (
      err instanceof ApiError &&
      (err.status === 400 || err.status === 404 || err.status === 503) &&
      err.body
    ) {
      return {
        outcome: 'rejected',
        status: err.status,
        error: extractApiError(err.body, err.message),
      }
    }
    throw err
  }
}

export const getDrivers = () => apiRequest<DriversListResponse>('/drivers')
export const getDriver = (name: string) =>
  apiRequest<DriverStatus>(`/drivers/${encodeURIComponent(name)}`)
export const getDriverTags = (name: string) =>
  apiRequest<DriverTagsResponse>(`/drivers/${encodeURIComponent(name)}/tags`)

export const getTransports = async (): Promise<TransportsListResponse> =>
  transportsListSchema.parse(await apiRequest<unknown>('/transports'))
export const getTransport = async (name: string): Promise<TransportStatus> =>
  transportStatusSchema.parse(await apiRequest<unknown>(`/transports/${encodeURIComponent(name)}`))
// Driver collection pause/resume: scheduler-level switch,
// config and connection untouched; tasks resume at the next tick.
export const pauseDriver = (name: string) =>
  apiRequest<void>(`/drivers/${encodeURIComponent(name)}/pause`, { method: 'POST' })

export const resumeDriver = (name: string) =>
  apiRequest<void>(`/drivers/${encodeURIComponent(name)}/resume`, { method: 'POST' })

export const getPausedDrivers = () => apiRequest<{ paused: string[] }>('/drivers/paused')

export const testTransport = async (name: string, targetId?: string) => {
  const query = targetId ? `?target_id=${encodeURIComponent(targetId)}` : ''
  const path = `/transports/${encodeURIComponent(name)}/test${query}`
  return transportTestSchema.parse(await apiRequest<unknown>(path, { method: 'POST' }))
}

export { getPointList, getTagSnapshot } from '@/api/endpoints/tagSnapshot'

export const getTags = () => apiRequest<GlobalTagsResponse>('/tags')
export { writeTag } from '@/api/endpoints/writeTag'

/**
 * Dead-letter queue view. `?source=` selects the queue:
 * - 'engine' (default): the write pipeline's failed commands
 * - 'ingress': commands rejected at the transport command channel — entries
 *   carry the extra `transport` field naming the rejecting transport
 *   (DeadLetterEntry.transport in types/models).
 */
export const getDeadLetters = (source?: 'engine' | 'ingress') =>
  apiRequest<DeadLetterResponse>(`/write/failed${source ? `?source=${source}` : ''}`)

export const getAlerts = async (options?: { signal?: AbortSignal }): Promise<AlertsResponse> =>
  alertsResponseSchema.parse(
    await apiRequest<unknown>('/alerts', { signal: options?.signal, cache: 'no-store' }),
  )

/** Acknowledge an active alert by its "rule|driver|tag" key (204 on success). */
export const ackAlert = async (key: string) => {
  const response = await apiRequest<unknown>('/alerts/ack', {
    method: 'POST',
    body: JSON.stringify({ key }),
  })
  if (response !== undefined) throw new Error('Expected an empty acknowledgement response')
}

export const getRules = () => apiRequest<RulesListResponse>('/rules')
// Rule name is the stable identifier across config reloads (an index can
// shift when rules are reordered); the backend resolves it server-side.
export const toggleRule = (name: string, disabled: boolean) =>
  apiRequest<void>('/rules/disable', {
    method: 'PATCH',
    body: JSON.stringify({ name, disabled }),
  })

/** Batch rule preview: one expression against generated samples. */
export interface RulePreviewCase {
  point: Record<string, unknown>
  expected?: boolean
}

export interface RulePreviewBatchResponse {
  compile_error?: string
  results: { index: number; matched: boolean; expected?: boolean; ok: boolean; error?: string }[]
  errors: number
}

export const previewRulesBatch = async (match: string, cases: RulePreviewCase[]) =>
  rulePreviewBatchResponseSchema.parse(
    await apiRequest<unknown>('/rules/preview/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ match, cases }),
    }),
  )

export const getStats = async (): Promise<StatsResponse> => {
  const stats = await apiRequest<StatsResponse>('/stats')
  if (stats.transport_stats == null) return stats
  return { ...stats, transport_stats: transportStatsSchema.parse(stats.transport_stats) }
}

/** Query for GET /diagnostics/snapshot; omitted fields are left to the server. */
export interface DiagnosticsSnapshotParams {
  driver?: string
  transport?: string
  tag?: string
  since?: string
  until?: string
  include?: readonly string[]
  limit?: number
}

// getDiagnosticsSnapshot collects the bounded evidence bundle a diagnosis is
// built from. The response is parsed here so a backend shape change fails at
// the boundary instead of reaching a model as partial evidence.
export const getDiagnosticsSnapshot = async (
  params: DiagnosticsSnapshotParams = {},
): Promise<DiagnosticsSnapshot> => {
  const query = new URLSearchParams()
  if (params.driver) query.set('driver', params.driver)
  if (params.transport) query.set('transport', params.transport)
  if (params.tag) query.set('tag', params.tag)
  if (params.since) query.set('since', params.since)
  if (params.until) query.set('until', params.until)
  if (params.include && params.include.length > 0) query.set('include', params.include.join(','))
  if (params.limit) query.set('limit', String(params.limit))
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  const raw = await apiRequest<unknown>(`/diagnostics/snapshot${suffix}`)
  return diagnosticsSnapshotSchema.parse(raw)
}
export const getMetricsText = () => apiRequest<string>('/metrics')

/** Server-side filtered write history. Pass {} for the unfiltered audit trail. */
export const getWriteHistoryFiltered = async (params: {
  request_id?: string
  driver?: string
  tag?: string
  since?: string
  limit?: number
}): Promise<WriteHistoryResponse> => {
  const q = new URLSearchParams()
  if (params.driver) q.set('driver', params.driver)
  if (params.tag) q.set('tag', params.tag)
  if (params.request_id) q.set('request_id', params.request_id)
  if (params.since) q.set('since', params.since)
  if (params.limit !== undefined) q.set('limit', String(params.limit))
  const qs = q.toString()
  return writeHistoryResponseSchema.parse(
    await apiRequest<unknown>(`/write/history${qs ? `?${qs}` : ''}`),
  )
}

// /version and /healthz/* are PUBLIC CoreC routes (registered outside the
// auth group); apiRequest still attaches the Bearer token, which the
// server ignores — the same /corec-proxy routing and header handling as
// every other endpoint (see getStats / getServerInfo).
export const getVersion = async (): Promise<VersionResponse> =>
  versionResponseSchema.parse(await apiRequest<unknown>('/version'))

export const getHealthzLive = async () =>
  healthzLiveResponseSchema.parse(await apiRequest<unknown>('/healthz/live'))

/**
 * Readiness probe, normalized: a 503 is the "not ready" OUTCOME, not a
 * transport error — the body carries the reason and per-component
 * connectivity, so parse it into { ready: false, ... } for a yellow
 * badge. Genuine failures (5xx other than 503, malformed 503 body,
 * timeouts) re-throw ApiError.
 */
export const getHealthzReady = async (): Promise<HealthzReadyResult> => {
  try {
    await healthzReadyResponseSchema.parse(await apiRequest<unknown>('/healthz/ready'))
    return { ready: true }
  } catch (err: unknown) {
    if (err instanceof ApiError && err.status === 503 && err.body) {
      try {
        const parsed = healthzNotReadyResponseSchema.parse(JSON.parse(err.body))
        return {
          ready: false,
          reason: parsed.reason,
          components: parsed.components,
        }
      } catch {
        // fall through to re-throw — an unparseable 503 body is a
        // contract violation, not a readiness state.
      }
    }
    throw err
  }
}

/**
 * Driver connectivity test (POST /drivers/test) — the backend spins up a
 * throwaway instance of `type` with `settings`, runs the same init→start
 * lifecycle a configured driver follows, and always tears it down. The
 * instance is never registered and nothing is persisted, so the operator
 * can validate a driver config BEFORE saving it.
 *
 * The 200 body is zod-parsed at this boundary. A 400 (unknown driver
 * type, settings the driver factory rejects) is normalized into
 * { outcome: 'rejected' } with the server message verbatim — it is the
 * answer, not a transport error. The 5s server-side timeout surfaces as a
 * 200 { ok: false, error: "driver test timed out after 5s" }.
 */
export const postDriverTest = async (
  type: string,
  settings: Record<string, unknown>,
  name?: string,
): Promise<DriverTestResult> => {
  const req: DriverTestRequest = { type, settings, name }
  try {
    const data = driverTestResponseSchema.parse(
      await apiRequest<unknown>('/drivers/test', {
        method: 'POST',
        body: JSON.stringify(req),
      }),
    )
    return { outcome: 'completed', data }
  } catch (err: unknown) {
    if (err instanceof ApiError && err.status === 400 && err.body) {
      return { outcome: 'rejected', error: extractApiError(err.body, err.message) }
    }
    throw err
  }
}

/**
 * Rule preview (POST /rules/preview) — trial-runs a match expression
 * against a sample data point in a scratch rule engine. The active rule
 * set is never touched, so rule authors can validate syntax and
 * semantics BEFORE saving instead of discovering a compile error only
 * when production data flows through a saved rule.
 *
 * The 200 body is zod-parsed at this boundary. A 400 (compile/eval
 * error) is returned verbatim by the backend precisely so the UI can
 * show it next to the expression editor — normalized here into
 * { outcome: 'error' } rather than thrown; 501 (engine without preview
 * support) lands there too. Genuine transport failures still throw
 * ApiError.
 */
export const postRulesPreview = async (
  match: string,
  point?: PreviewDataPointInput,
): Promise<RulesPreviewResult> => {
  // Validate the outgoing sample point at the boundary: a malformed form
  // payload (unknown DataType, out-of-range quality) must surface here,
  // not on the backend.
  const validatedPoint = point === undefined ? undefined : previewDataPointSchema.parse(point)
  try {
    const res = rulesPreviewResponseSchema.parse(
      await apiRequest<unknown>('/rules/preview', {
        method: 'POST',
        body: JSON.stringify(
          validatedPoint === undefined ? { match } : { match, point: validatedPoint },
        ),
      }),
    )
    return { outcome: 'evaluated', matched: res.matched }
  } catch (err: unknown) {
    if (err instanceof ApiError && (err.status === 400 || err.status === 501) && err.body) {
      return { outcome: 'error', status: err.status, error: extractApiError(err.body, err.message) }
    }
    throw err
  }
}
