import { BellRing } from 'lucide-react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { formatRelativeTime } from '@/lib/tagExplorer'
import { alertId, useAlertStore } from '@/stores/alertStore'
import type { Alert } from '@/types/models'

function RuleAlertRow({ alert }: { alert: Alert }) {
  const { t } = useTranslation()
  const errorId = useId()
  const ack = useAlertStore((s) => s.acknowledge)
  const trusted = useAlertStore((s) => s.snapshotStatus === 'ready')
  const result = useAlertStore((s) => s.acknowledgements.get(alertId(alert)))
  const failed = result === 'missing' || result === 'failed'
  return (
    <div className="flex flex-col md:flex-row md:items-center gap-2 md:gap-3 rounded-md border border-border/60 px-3 py-2">
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <div className="flex items-center gap-2 flex-wrap">
          <Badge
            variant={alert.acked ? 'secondary' : 'destructive'}
            className="max-w-full whitespace-normal"
          >
            {alert.rule}
          </Badge>
          <span className="text-sm font-mono">
            {alert.driver}/{alert.tag}
          </span>
          {alert.value != null && (
            <span className="text-sm font-mono font-semibold text-status-warning">
              {String(alert.value)}
            </span>
          )}
        </div>
        <div
          className="text-xs text-muted-foreground mt-1"
          title={new Date(alert.first_fired).toLocaleString()}
        >
          {t('alerts.alertFires', {
            count: alert.count,
            time: formatRelativeTime(alert.first_fired, t).text,
          })}
          {alert.acked && alert.acked_at && ` · ${formatRelativeTime(alert.acked_at, t).text}`}
        </div>
        {failed && (
          <p id={errorId} role="alert" className="mt-1 text-sm text-status-error">
            {t(result === 'missing' ? 'alerts.ackMissing' : 'alerts.ackFailed')}
          </p>
        )}
      </div>
      {alert.acked ? (
        <Badge variant="secondary">{t('alerts.ackedLabel')}</Badge>
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={!trusted || !ack || result === 'pending'}
          onClick={() => void ack?.(alert)}
          aria-describedby={failed ? errorId : undefined}
          aria-label={t('alerts.ackAlertAria', {
            rule: alert.rule,
            driver: alert.driver,
            tag: alert.tag,
          })}
        >
          {result === 'pending' ? t('alerts.acking') : t('alerts.ackAlert')}
        </Button>
      )}
    </div>
  )
}

export function RuleAlertCard() {
  const { t, i18n } = useTranslation()
  const alerts = useAlertStore((s) => s.ruleAlerts)
  const status = useAlertStore((s) => s.snapshotStatus)
  const at = useAlertStore((s) => s.snapshotAt)
  const live = useAlertStore((s) => s.streamOpen)
  const refresh = useAlertStore((s) => s.refreshAlerts)
  const busy = useAlertStore((s) => s.snapshotRefreshing)
  const ready = status === 'ready'
  return (
    <Card className="border-border bg-card card-enter">
      <CardHeader className="p-4 pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
        <div>
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <BellRing className="w-4 h-4 text-status-warning" aria-hidden />
            {t('alerts.ruleAlertsCard')}
          </CardTitle>
          <CardDescription className="text-xs">{t('alerts.ruleAlertsDesc')}</CardDescription>
        </div>
        <Button size="sm" variant="outline" disabled={!refresh || busy} onClick={() => refresh?.()}>
          {t(ready ? 'alerts.refresh' : 'alerts.retry')}
        </Button>
      </CardHeader>
      <CardContent className="p-4 pt-0 space-y-2">
        <div
          role="status"
          className={
            ready && live ? 'text-muted-foreground text-sm' : 'text-status-warning text-sm'
          }
        >
          {ready
            ? t(live ? 'alerts.snapshotLive' : 'alerts.snapshotOnly')
            : t(`alerts.snapshot.${status}`)}
          {!ready && alerts.length > 0 && ` ${t('alerts.partial', { count: alerts.length })}`}
        </div>
        {at !== null && (
          <p className="text-xs text-muted-foreground">
            {t('alerts.snapshotAt', { time: new Date(at).toLocaleString(i18n.language) })}
          </p>
        )}
        {ready && !alerts.length && (
          <p className="text-sm py-2">
            {t(live ? 'alerts.noActiveAlerts' : 'alerts.emptySnapshot')}
          </p>
        )}
        {alerts.map((alert) => (
          <RuleAlertRow key={alertId(alert)} alert={alert} />
        ))}
      </CardContent>
    </Card>
  )
}
