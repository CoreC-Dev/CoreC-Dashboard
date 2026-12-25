import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

export function NoTransportsNotice({ to }: { to: string | undefined }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5 rounded-md border border-dashed p-6 text-center text-xs text-muted-foreground">
      <p>{`${t('ruleWizard.noTransports')} ${t('ruleWizard.noTransportsHint')}`}</p>
      {to && (
        <Link to={to} className="font-medium text-primary hover:underline">
          {t('ruleWizard.goCreateTransport')}
        </Link>
      )}
    </div>
  )
}
