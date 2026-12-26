import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useAlertStore } from '@/stores/alertStore'
import type { HealthzReadyResult } from '@/types/api'
import type { EngineStats } from '@/types/models'

export function monitoringReady(stats: EngineStats | undefined, readiness?: HealthzReadyResult) {
  const buffer = stats?.offline_buffer
  return readiness?.ready && (!buffer || buffer.state === 'active' || buffer.state === 'disabled')
}

export function DashboardReadiness({
  stats,
  readiness,
  diagnostics,
  alerts,
  updatedAt,
  stale,
}: {
  stats: EngineStats
  readiness?: HealthzReadyResult
  diagnostics: string
  alerts: string
  updatedAt: number
  stale: boolean
}) {
  const { t, i18n } = useTranslation()
  const count = useAlertStore((s) => (s.snapshotStatus === 'ready' ? s.ruleAlerts.length : null))
  const snapshotAt = useAlertStore((s) => s.snapshotAt)
  const live = useAlertStore((s) => s.streamOpen)
  const buffer = stats.offline_buffer?.state
  const failed = buffer === 'degraded' || buffer === 'unavailable'
  const idle = stats.drivers === 0 && stats.transports === 0
  const running = /^(running|ok)$/i.test(stats.status)
  const ready = !stale && running && monitoringReady(stats, readiness)
  const reason = readiness && !readiness.ready ? readiness.reason : null
  const notReady = readiness?.ready === false || failed
  return (
    <div className="flex flex-wrap justify-between gap-3 text-sm">
      <div className="min-w-0 flex-1 basis-64">
        <div role="status" className={ready ? 'text-foreground' : 'text-status-warning'}>
          {running && `${t('dashboard.processRunning')} · `}
          {failed &&
            `${t(buffer === 'degraded' ? 'dashboard.bufferDegraded' : 'dashboard.bufferUnavailable')} · `}
          {ready
            ? t(idle ? 'dashboard.idle' : 'dashboard.ready')
            : t(notReady ? 'dashboard.notReady' : 'dashboard.readinessUnknown')}
          {failed && (
            <p>
              {t(
                buffer === 'degraded' ? 'dashboard.degradedImpact' : 'dashboard.unavailableImpact',
              )}
            </p>
          )}
          {reason && !failed && <p className="break-words">{reason}</p>}
        </div>
        <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          {t('dashboard.statsAt', { time: new Date(updatedAt).toLocaleString(i18n.language) })}
          <Link className="text-primary underline" to={diagnostics}>
            {t('nav.diagnostics')}
          </Link>
        </div>
      </div>
      <Link className="flex flex-col items-start gap-1 text-sm" to={alerts}>
        <span className="font-semibold underline">
          {t('alerts.ruleAlertsCard')}: {count ?? t('alerts.unverified')}
        </span>
        {snapshotAt !== null && (
          <span className="text-xs text-muted-foreground">
            {t('alerts.snapshotAt', { time: new Date(snapshotAt).toLocaleString(i18n.language) })}
          </span>
        )}
        {count !== null && !live && (
          <span className="text-xs text-status-warning">{t('alerts.snapshotOnly')}</span>
        )}
      </Link>
    </div>
  )
}

export function QueryNotice({
  query,
  valid,
  source,
}: {
  query: {
    isPending: boolean
    isPaused: boolean
    isFetching: boolean
    isError: boolean
    dataUpdatedAt: number
    refetch: () => Promise<unknown>
  }
  valid: boolean
  source: string
}) {
  const { t, i18n } = useTranslation()
  if (query.isPending && !query.isPaused)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('common.loading')}
      </p>
    )
  if (!query.isError && !query.isPaused && valid) return null
  return (
    <div
      role="status"
      className="mb-2 flex flex-wrap items-center gap-2 text-sm text-status-warning"
    >
      <span>
        {t('dashboard.sourceFailed', { source })}
        {valid &&
          query.dataUpdatedAt > 0 &&
          ` ${t('dashboard.staleAt', { time: new Date(query.dataUpdatedAt).toLocaleString(i18n.language) })}`}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={query.isFetching}
        aria-label={`${t('common.retry')}: ${source}`}
        onClick={() => void query.refetch()}
      >
        {t('common.retry')}
      </Button>
    </div>
  )
}
