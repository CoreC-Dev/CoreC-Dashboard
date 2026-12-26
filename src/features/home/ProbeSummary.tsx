import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import type { CoreCInstance } from '@/types/models'

export function ProbeSummary({
  info,
  diagnostics,
}: {
  info: NonNullable<CoreCInstance['lastKnownInfo']>
  diagnostics?: string
}) {
  const { t } = useTranslation()
  const ready =
    info.readiness === 'ready'
      ? t('instances.ready')
      : info.readiness === 'not_ready'
        ? t('instances.notReady')
        : t('instances.readyUnknown')
  const warning = info.buffer || info.readiness === 'not_ready'
  const idle =
    !warning &&
    info.status === 'running' &&
    info.stats?.drivers === 0 &&
    info.stats.transports === 0
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      <p>
        {info.version
          ? t('instances.testSuccess', { version: info.version })
          : t('instances.apiVerified')}
      </p>
      <p className="text-xs text-muted-foreground">
        {ready} · {t('instances.streamUntested')}
      </p>
      {idle && <p>{t('instances.idle')}</p>}
      {warning && (
        <div className="rounded-lg border border-status-warning/60 bg-status-warning/10 p-2 text-foreground">
          <strong>
            {info.status === 'running' && `${t('instances.running')} · `}
            {info.buffer
              ? t(
                  info.buffer === 'degraded'
                    ? 'instances.bufferDegraded'
                    : 'instances.bufferUnavailable',
                )
              : ready}
          </strong>
          {info.buffer && <p>{t('instances.bufferImpact')}</p>}
          {diagnostics && (
            <Link className="inline-block py-1 underline underline-offset-4" to={diagnostics}>
              {t('instances.diagnose')}
            </Link>
          )}
        </div>
      )}
    </div>
  )
}
