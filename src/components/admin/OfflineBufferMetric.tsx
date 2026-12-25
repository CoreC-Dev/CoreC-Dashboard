import { useTranslation } from 'react-i18next'
import type { MetricEntry } from '@/lib/prometheus'

function bufferState(metrics: MetricEntry[]) {
  const states = metrics.filter((m) => m.name === 'corec_offline_buffer_state' && m.value === 1)
  const state = states.length === 1 ? states[0].labels.state : null
  switch (state) {
    case 'active':
    case 'disabled':
    case 'degraded':
    case 'unavailable':
      return state
    default:
      return 'unknown'
  }
}

export function OfflineBufferMetric({ metrics }: { metrics: MetricEntry[] }) {
  const { t } = useTranslation()
  const state = bufferState(metrics)
  const count = (name: string) => {
    const value = metrics.find((m) => m.name === name)?.value
    return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : null
  }
  const pending = count('corec_offline_buffer_pending')
  const errors = count('corec_offline_buffer_write_errors_total')
  const failed = state === 'degraded' || state === 'unavailable'
  return (
    <dl className="min-w-0 p-3 rounded-lg bg-muted/40 border border-border text-center">
      <dt className="text-xs text-muted-foreground uppercase font-semibold">
        {t('diagnostics.offlineBuffer')}
      </dt>
      <dd className={`mt-1 font-semibold ${failed ? 'text-status-error' : ''}`}>
        {t(`diagnostics.bufferState.${state}`)}
      </dd>
      {state !== 'disabled' && state !== 'unavailable' && pending !== null && (
        <dd className="text-sm font-mono">
          {pending} {t('diagnostics.batches')}
        </dd>
      )}
      {errors !== null && errors > 0 && (
        <dd className="text-xs">{t('diagnostics.bufferWriteErrors', { count: errors })}</dd>
      )}
    </dl>
  )
}
