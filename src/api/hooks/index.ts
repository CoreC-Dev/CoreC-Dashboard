import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import * as api from '@/api/endpoints'
import { configMutation, readConfigSnapshot, recordReceipt } from '@/api/hooks/configDocument'
import { CoreCWebSocket, type WSStatus } from '@/api/websocket'
import { invalidateWriteTargets } from '@/api/writeTarget'
import { useConnectionStore } from '@/stores/connectionStore'
import { makeStreamId, useWsStatusStore } from '@/stores/wsStatusStore'
import type { RulesPreviewRequest } from '@/types/api'
import type { ConfigPatch, ConfigRestore, ConfigUpdate } from '@/types/configDocument'
import type { WriteCommand } from '@/types/models'

// A disconnect and reconnect can occur between two React renders.
useConnectionStore.subscribe((state, previous) => {
  if (state.isConnected !== previous.isConnected) invalidateWriteTargets()
})

function useConnectedQuery<T>({
  queryKey,
  queryFn,
  refetchInterval,
  enabled,
}: {
  queryKey: unknown[]
  queryFn: () => Promise<T>
  refetchInterval?: number | false
  enabled?: boolean
}) {
  const isConnected = useConnectionStore((s) => s.isConnected)
  return useQuery({
    queryKey,
    queryFn,
    enabled: isConnected && (enabled ?? true),
    ...(refetchInterval !== undefined ? { refetchInterval } : {}),
  })
}

export function useServerInfo() {
  return useConnectedQuery({
    queryKey: ['serverInfo'],
    queryFn: api.getServerInfo,
    refetchInterval: 30000,
  })
}

export function useDrivers() {
  return useConnectedQuery({
    queryKey: ['drivers'],
    queryFn: api.getDrivers,
    refetchInterval: 15000,
  })
}

export function useDriver(name: string) {
  return useConnectedQuery({
    queryKey: ['driver', name],
    queryFn: () => api.getDriver(name),
    enabled: !!name,
    refetchInterval: 5000,
  })
}

export { usePauseDriver, usePausedDrivers, useResumeDriver } from '@/api/hooks/driverPause'

export function useDriverTags(name: string) {
  return useConnectedQuery({
    queryKey: ['driverTags', name],
    queryFn: () => api.getDriverTags(name),
    enabled: !!name,
    refetchInterval: 5000,
  })
}

export function useTransports() {
  return useConnectedQuery({
    queryKey: ['transports'],
    queryFn: api.getTransports,
    refetchInterval: 15000,
  })
}

export function useTransport(name: string) {
  return useConnectedQuery({
    queryKey: ['transport', name],
    queryFn: () => api.getTransport(name),
    enabled: !!name,
    refetchInterval: 5000,
  })
}

export function useTagSnapshot() {
  return useConnectedQuery({
    queryKey: ['tags', 'snapshot'],
    queryFn: () => api.getTagSnapshot(),
  })
}

export function useRules() {
  return useConnectedQuery({
    queryKey: ['rules'],
    queryFn: api.getRules,
    refetchInterval: 15000,
  })
}

export function useStats() {
  return useConnectedQuery({
    queryKey: ['stats'],
    queryFn: api.getStats,
    refetchInterval: 5000,
  })
}

export function useConfigs() {
  return useConnectedQuery({
    queryKey: ['configs'],
    queryFn: api.getConfigs,
  })
}

/** Sensitive editor source with the exact version, capabilities and persistence receipt. */
export function useConfigSnapshot() {
  return useConnectedQuery({
    queryKey: ['configsRaw'],
    queryFn: readConfigSnapshot,
  })
}

/** Read-only consumers need only the YAML, never a separately cached version. */
export function useConfigRaw() {
  const query = useConfigSnapshot()
  return { ...query, data: query.data?.yaml }
}

/**
 * Dead-letter queue view. `source` selects the queue: 'engine' (default)
 * is the write pipeline's failed commands; 'ingress' is the
 * transport command-channel drops (GET /write/failed?source=ingress),
 * whose entries carry the extra `transport` field.
 */
export function useDeadLetters(source: 'engine' | 'ingress' = 'engine') {
  // Low-urgency diagnostic queue: 15s poll cadence.
  return useConnectedQuery({
    queryKey: ['deadLetters', source],
    queryFn: () => api.getDeadLetters(source === 'engine' ? undefined : source),
    refetchInterval: 15000,
  })
}

export function useWriteTag() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (cmd: WriteCommand) => api.writeTag(cmd),
    retry: false,
    // Never queue a physical command to resume after an offline interval.
    networkMode: 'always',
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: ['tags'] })
      queryClient.invalidateQueries({ queryKey: ['deadLetters'] })
      // The write audit trail must reflect the write immediately rather
      // than waiting for the next poll.
      queryClient.invalidateQueries({ queryKey: ['writeHistory'] })
      // Invalidate the specific driver's tags and status so the UI reflects
      // the write immediately rather than waiting for the next poll.
      queryClient.invalidateQueries({ queryKey: ['driverTags', variables.driver] })
      queryClient.invalidateQueries({ queryKey: ['driver', variables.driver] })
    },
  })
}

export function useToggleRule() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ name, disabled }: { name: string; disabled: boolean }) =>
      api.toggleRule(name, disabled),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rules'] })
    },
  })
}

export function usePatchConfig() {
  const queryClient = useQueryClient()
  return useMutation({
    ...configMutation((data: ConfigPatch) => api.patchConfigs(data)),
    onSuccess: (receipt) => {
      recordReceipt(queryClient, receipt)
      queryClient.invalidateQueries({ queryKey: ['configs'] })
      // Verify the PATCH against this one fresh read before rebasing edits.
      return queryClient.invalidateQueries({ queryKey: ['configsRaw'] })
    },
  })
}

export function useUpdateConfig() {
  const queryClient = useQueryClient()
  return useMutation({
    ...configMutation((data: ConfigUpdate) => api.updateConfigs(data)),
    onSuccess: (receipt) => {
      recordReceipt(queryClient, receipt)
      // After a successful reload, the active config changed — invalidate both
      // the summary and the raw config view so the editor reflects the new
      // state on next read.
      queryClient.invalidateQueries({ queryKey: ['configs'] })
      queryClient.invalidateQueries({ queryKey: ['configsRaw'] })
      // A successful disk write may have added a rollback snapshot.
      queryClient.invalidateQueries({ queryKey: ['configBackups'] })
      // A config reload restarts the engine, so runtime state (drivers,
      // transports, rules, stats, tags, dead letters) may all change.
      // Invalidate them so the UI doesn't show stale data until the next
      // polling interval.
      queryClient.invalidateQueries({ queryKey: ['drivers'] })
      queryClient.invalidateQueries({ queryKey: ['transports'] })
      queryClient.invalidateQueries({ queryKey: ['rules'] })
      queryClient.invalidateQueries({ queryKey: ['stats'] })
      queryClient.invalidateQueries({ queryKey: ['tags'] })
      queryClient.invalidateQueries({ queryKey: ['deadLetters'] })
    },
  })
}

/**
 * Server-side dry-run validation of a config payload via
 * POST /configs/validate. Runs parse + config validation WITHOUT applying,
 * so the operator can catch errors before committing a PUT /configs.
 *
 * Returns { valid: true } on success or { valid: false, error: string } on
 * validation failure (the endpoint wrapper normalizes a 400 into this shape,
 * so the mutation resolves rather than throwing for ordinary validation
 * errors; genuine transport/500 errors still throw).
 */
export function useValidateConfig() {
  return useMutation({
    mutationFn: (payload: string) => api.validateConfigs(payload),
  })
}

/**
 * Prometheus /metrics text. Used by the Diagnostics page with a configurable
 * refetchInterval; polling is managed by TanStack Query.
 */
export function useMetrics(refetchInterval: number | false = 12_000) {
  return useConnectedQuery({
    queryKey: ['metrics'],
    queryFn: api.getMetricsText,
    refetchInterval,
  })
}

export { useDriverTest, useTransportTest } from '@/api/hooks/probes'

/**
 * Write operation history (GET /write/history) — the audit trail of every
 * tag write (forward API + reverse stream commands), newest-first, capped
 * server-side (writeAuditCapacity). Polls at the 15s diagnostic cadence.
 */
export function useWriteHistory(params?: {
  request_id?: string
  driver?: string
  tag?: string
  since?: string
  limit?: number
}) {
  // The query key includes the filter params so a param change refetches
  // rather than serving a stale cached page.
  return useConnectedQuery({
    queryKey: [
      'writeHistory',
      params?.driver,
      params?.tag,
      params?.since,
      params?.limit,
      params?.request_id,
    ],
    queryFn: () => api.getWriteHistoryFiltered(params ?? {}),
    refetchInterval: 15000,
  })
}

/**
 * CoreC version (GET /version, public). Static for the process lifetime;
 * polled at the serverInfo cadence so the Diagnostics health strip shows an
 * authoritative version even before/without a successful authed GET / probe.
 */
export function useVersion() {
  return useConnectedQuery({
    queryKey: ['version'],
    queryFn: api.getVersion,
    refetchInterval: 30000,
  })
}

/**
 * Liveness probe (GET /healthz/live, public) — 200 {"status":"alive"}
 * whenever the process can serve HTTP. 15s diagnostic cadence.
 */
export function useHealthzLive() {
  return useConnectedQuery({
    queryKey: ['healthzLive'],
    queryFn: api.getHealthzLive,
    refetchInterval: 15000,
  })
}

/**
 * Readiness probe (GET /healthz/ready, public) — resolves to
 * { ready: true } or { ready: false, reason, components } (the endpoint
 * wrapper normalizes the 503 not-ready body). Only transport-level
 * failures land in isError.
 */
export function useHealthzReady() {
  return useConnectedQuery({
    queryKey: ['healthzReady'],
    queryFn: api.getHealthzReady,
    refetchInterval: 15000,
  })
}

/**
 * Rule preview (POST /rules/preview) — trial-runs the wizard's current
 * match expression against a sample data point in a scratch engine; the
 * active rule set is never touched. Compile/eval errors (400) and
 * unsupported-engine 501s are normalized into { outcome: 'error' } by
 * the endpoint wrapper so the playground can show the message verbatim;
 * only transport-level failures land in isError.
 *
 * Intentionally no cache invalidation: a preview mutates nothing.
 */
export function useRulesPreview() {
  return useMutation({
    mutationFn: (req: RulesPreviewRequest) => api.postRulesPreview(req.match, req.point),
  })
}

// Server-side config backups (/configs/backups*)

/**
 * Retained server-side config backups (GET /configs/backups), newest
 * first. Not polled: the set changes only on reload-driven snapshots and
 * manual restores, and useUpdateConfig/useRestoreConfigBackup invalidate
 * this key whenever either happens.
 */
export function useConfigBackups() {
  return useConnectedQuery({
    queryKey: ['configBackups'],
    queryFn: api.getConfigBackups,
  })
}

/**
 * Raw YAML text of one backup (GET /configs/backups/{name}) — same
 * plaintext-secrets posture as useConfigRaw, fetched lazily only while
 * the diff dialog for that backup is open (enabled gate).
 */
export function useConfigBackupContent(name: string | undefined) {
  return useConnectedQuery({
    queryKey: ['configBackupContent', name],
    queryFn: () => api.getConfigBackupContent(name as string),
    enabled: !!name,
  })
}

/**
 * Manually snapshot the current on-disk config (POST /configs/backups).
 * Distinct from the automatic pre-overwrite snapshots: this is an explicit
 * operator checkpoint. On created, only the backup list goes stale (the
 * running config did not change).
 */
export function useCreateConfigBackup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => api.createConfigBackup(),
    onSuccess: (result) => {
      if (result.outcome !== 'created') return
      queryClient.invalidateQueries({ queryKey: ['configBackups'] })
    },
  })
}

/**
 * Restore a server-side config backup (POST /configs/backups/{name}/restore).
 * The backend replays the backup through the full PUT /configs reload chain,
 * so a success invalidates the same broad runtime surface as useUpdateConfig
 * — plus the backup list, which may gain a snapshot of the replaced
 * file. Rejected restores (400/404/503) resolve with
 * { outcome: 'rejected' } instead of erroring, so the panel can show the
 * server's message verbatim.
 */
export function useRestoreConfigBackup() {
  const queryClient = useQueryClient()
  return useMutation({
    ...configMutation((data: ConfigRestore) => api.restoreConfigBackup(data)),
    onSuccess: (result) => {
      if (result.outcome !== 'restored') return
      recordReceipt(queryClient, result.receipt)
      // Mirror useUpdateConfig: a restore reloads the engine, so every
      // runtime view may change.
      queryClient.invalidateQueries({ queryKey: ['configs'] })
      queryClient.invalidateQueries({ queryKey: ['configsRaw'] })
      queryClient.invalidateQueries({ queryKey: ['configBackups'] })
      queryClient.invalidateQueries({ queryKey: ['drivers'] })
      queryClient.invalidateQueries({ queryKey: ['transports'] })
      queryClient.invalidateQueries({ queryKey: ['rules'] })
      queryClient.invalidateQueries({ queryKey: ['stats'] })
      queryClient.invalidateQueries({ queryKey: ['tags'] })
      queryClient.invalidateQueries({ queryKey: ['deadLetters'] })
    },
  })
}

export { ApiError } from '@/api/client'
export { CoreCWebSocket, makeStreamId, useWsStatusStore, type WSStatus }

/**
 * React hook that manages a CoreCWebSocket lifecycle.
 * Creates the socket on mount (or when path/params change), destroys on cleanup.
 * Callbacks are stored in refs so they can change without triggering reconnects.
 *
 * The socket is ALSO wired into the global WS status store:
 * every status change feeds the AppShell badge + monitor banner, message
 * activity pings the "last update" timestamp (throttled in the store),
 * and limiter drops feed the rate-limit hint. Status goes to the store
 * sink first; the consumer-provided onStatus is chained after it.
 */
export function useCoreCWebSocket<T>(
  path: string,
  params: Record<string, string>,
  onMessage: (data: T) => void,
  onStatus?: (status: WSStatus) => void,
): void {
  const msgRef = useRef(onMessage)
  const statusRef = useRef(onStatus)
  msgRef.current = onMessage
  statusRef.current = onStatus

  const paramsKey = JSON.stringify(params)

  // biome-ignore lint/correctness/useExhaustiveDependencies: paramsKey (JSON.stringify of params) is an intentional stable dep — reconnect only when path or serialized params change, not on every render with a new params object.
  useEffect(() => {
    const id = makeStreamId(path.replace(/^\//, ''))
    let ws: CoreCWebSocket<T> | null = null
    const statusStore = useWsStatusStore.getState()
    const sink = statusStore.registerStream(id)
    statusStore.attachReconnect(id, () => ws?.reconnect())
    ws = new CoreCWebSocket<T>(
      path,
      params,
      (data) => {
        useWsStatusStore.getState().touchStream(id)
        msgRef.current(data)
      },
      (status) => {
        sink(status)
        statusRef.current?.(status)
      },
      (dropped) => useWsStatusStore.getState().reportDropped(id, dropped),
    )
    return () => {
      ws?.destroy()
      useWsStatusStore.getState().unregisterStream(id)
    }
  }, [path, paramsKey])
}
