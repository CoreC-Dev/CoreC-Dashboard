import { ShieldAlert } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'
import type { ConsentChoice } from '@/components/ai/useModelConsent'
import { Button } from '@/components/ui/button'

/** The approval that stands between an external host and this exact request body. */
export const ExternalConfirm: React.FC<{
  host: string
  origin?: string
  model?: string
  canGrantTask?: boolean
  target: string
  bytes: number
  categories: string[]
  tools?: string[]
  onApprove: (choice: Exclude<ConsentChoice, false>) => void
  onCancel: () => void
}> = ({
  host,
  origin,
  target,
  bytes,
  categories,
  tools,
  model,
  canGrantTask,
  onApprove,
  onCancel,
}) => {
  const { t } = useTranslation()
  const labels = categories.map((key) => t(`aiTask.data.${key}`, { defaultValue: key }))
  return (
    <div className="rounded-md border border-amber-500 bg-card p-3 space-y-2 text-sm [overflow-wrap:anywhere]">
      <div role="status" className="flex items-center gap-2 font-medium">
        <ShieldAlert className="w-4 h-4" />
        {t('aiTask.egressTitle')}
      </div>
      <p>{t('aiTask.egressBody', { host: origin ?? host })}</p>
      <p className="font-medium">
        {target}
        {model && ` → ${model}`}
      </p>
      <p className="text-xs">{t('aiTask.egressBytes', { bytes })}</p>
      <p className="text-xs">{t('aiTask.egressCategories', { categories: labels.join(', ') })}</p>
      {tools?.length ? <p className="text-xs font-mono">{tools.join(', ')}</p> : null}
      {canGrantTask && (
        <p className="text-xs text-muted-foreground">{t('aiTask.egressRemember')}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onCancel}>
          {t('aiTask.egressCancel')}
        </Button>
        <Button size="sm" onClick={() => onApprove('once')}>
          {t('aiTask.egressOnce')}
        </Button>
        {canGrantTask && (
          <Button size="sm" variant="outline" onClick={() => onApprove('task')}>
            {t('aiTask.egressAllow')}
          </Button>
        )}
      </div>
    </div>
  )
}
