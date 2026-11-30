import { ShieldAlert } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'

/** The approval that stands between an external host and the request body. */
export const ExternalConfirm: React.FC<{
  host: string
  bytes: number
  categories: string[]
  onApprove: () => void
  onCancel: () => void
}> = ({ host, bytes, categories, onApprove, onCancel }) => {
  const { t } = useTranslation()
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2 text-sm">
      <div className="flex items-center gap-2 font-medium text-amber-900">
        <ShieldAlert className="w-4 h-4" />
        {t('aiTask.egressTitle')}
      </div>
      <p className="text-amber-900/90">{t('aiTask.egressBody', { host })}</p>
      <p className="text-xs text-amber-900/80">{t('aiTask.egressBytes', { bytes })}</p>
      <p className="text-xs text-amber-900/80">
        {t('aiTask.egressCategories', { categories: categories.join(', ') })}
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={onApprove}>
          {t('aiTask.egressAllow')}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          {t('aiTask.egressCancel')}
        </Button>
      </div>
    </div>
  )
}
