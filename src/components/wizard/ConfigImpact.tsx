import { useTranslation } from 'react-i18next'
import type { ConfigPreflight } from '@/hooks/useConfigPreflight'

interface ConfigImpactProps {
  preflight: ConfigPreflight
  source: 'form' | 'yaml' | 'entity' | 'backup'
  backup?: string
  estimatedRestart: boolean
}

/** Server impact belongs to this candidate. Missing fields on legacy servers are not approvals. */
export function ConfigImpact({ preflight, source, backup, estimatedRestart }: ConfigImpactProps) {
  const { t } = useTranslation()
  const { state, etag, restart, instanceId, envMaterialization } = preflight
  const restartNeeded = restart ? restart.length > 0 : estimatedRestart
  const reviewed = state === 'ready' || state === 'unsupported'
  return (
    <div className="space-y-2 text-xs">
      <div className="space-y-1 rounded-md border p-2.5">
        <p className="font-semibold">
          {t(`applyDialog.source.${source}`)} {backup}
        </p>
        {instanceId && <p>{t('applyDialog.instance', { instance: instanceId })}</p>}
        {etag ? (
          <p className="font-mono">{t('applyDialog.version', { etag })}</p>
        ) : (
          reviewed && <p className="text-status-warning">{t('applyDialog.unprotected')}</p>
        )}
        {state !== 'error' && <p role="status">{t(`applyDialog.preflight.${state}`)}</p>}
      </div>
      <div className="space-y-1.5 rounded-md border border-status-warning/30 bg-status-warning/10 p-2.5 text-status-warning">
        <p>{t('applyDialog.engineSuspendWarning')}</p>
        {source === 'backup' && <p>{t('config.backupsRestoreWarning')}</p>}
        {reviewed && envMaterialization !== false && (
          <p role="alert" className="font-semibold">
            {t(envMaterialization ? 'applyDialog.envMaterialization' : 'applyDialog.envUnknown')}
          </p>
        )}
        {reviewed && restartNeeded && (
          <p className="font-semibold">
            {t(restart ? 'applyDialog.restartRequiredWarning' : 'applyDialog.restartEstimated')}{' '}
            {restart?.join(', ')}
          </p>
        )}
      </div>
    </div>
  )
}
