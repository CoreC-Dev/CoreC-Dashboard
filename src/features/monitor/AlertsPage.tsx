import {
  AlertOctagon,
  AlertTriangle,
  Bell,
  BellOff,
  BellRing,
  Search,
  ShieldAlert,
} from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isUnauthorized } from '@/api/connectionProbe'
import { useDeadLetters, useRules } from '@/api/hooks'
import { AlertBriefingAction } from '@/components/ai/AlertBriefingAction'
import { DeadLetterReplayList } from '@/components/monitor/DeadLetterReplayList'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { RuleAlertCard } from '@/features/monitor/RuleAlertCard'
import { cn } from '@/lib/cn'
import { formatRelativeTime } from '@/lib/tagExplorer'
import { validWriteQueue } from '@/lib/writeQueue'
import { MAX_ALERT_EVENTS, useAlertStore } from '@/stores/alertStore'
import type { LogEvent } from '@/types/models'

/**
 * Alerts — live warning/error feed + dead letter queue.
 *
 * The /logs subscription lives in the instance-level AlertStreamProvider
 * (mounted by AppShell), which keeps sounds/notifications/badge alive on
 * every route; this page renders the shared alertStore feed, so visiting
 * it does not open a second /logs socket (subscription dedupe). The page
 * owns the display and the sound/notification preference toggles (they
 * write through the store so the global provider honors them).
 */
export const AlertsPage: React.FC = () => {
  const { t } = useTranslation()
  const {
    data: deadLettersData,
    dataUpdatedAt,
    refetch,
    isFetching,
    isPending,
    isPaused,
    isError,
    error,
  } = useDeadLetters()
  const rules = useRules()

  // Shared, provider-fed feed (bounded, newest first). While this page is
  // mounted, arriving error events count as "seen" — the sidebar badge's
  // unread counter is frozen at 0 and new events don't re-arm it.
  const liveLogs = useAlertStore((s) => s.events)
  // First-class rule alerts: fed by the provider's
  // /alerts/stream + GET /alerts hydration; acknowledged here by key.
  const ruleAlerts = useAlertStore((s) => s.ruleAlerts)
  const verified = useAlertStore((s) => s.snapshotStatus === 'ready')
  const soundEnabled = useAlertStore((s) => s.soundEnabled)
  const warnSoundEnabled = useAlertStore((s) => s.warningSoundEnabled)
  const notifEnabled = useAlertStore((s) => s.notificationsEnabled)
  const toggleSound = useAlertStore((s) => s.toggleSound)
  const toggleWarnSound = useAlertStore((s) => s.toggleWarningSound)
  const toggleNotifications = useAlertStore((s) => s.toggleNotifications)
  const setViewing = useAlertStore((s) => s.setViewing)

  useEffect(() => {
    setViewing(true)
    return () => setViewing(false)
  }, [setViewing])

  // When the browser has notifications hard-denied, the toggle shows the
  // blocked state instead of "on".
  const notifBlocked =
    notifEnabled && typeof Notification !== 'undefined' && Notification.permission === 'denied'

  const [logFilter, setLogFilter] = useState('')
  const [logLevel, setLogLevel] = useState<'all' | 'warning' | 'error'>('all')

  const queue = !isUnauthorized(error) && validWriteQueue(deadLettersData) ? deadLettersData : null
  const queueError = isError || isPaused || (!isPending && !queue)
  const alertRuleCount =
    rules.isSuccess && !rules.isPaused && Array.isArray(rules.data?.rules)
      ? rules.data.rules.filter((r) => r?.action === 'alert').length
      : null

  // Filter the live warning/error feed by text content and severity level.
  // The store handler already keeps only level >= 4 (warnings + errors);
  // the level filter here narrows that further to warnings-only (4–7) or
  // errors-only (8+).
  const filteredLogs = useMemo(() => {
    const term = logFilter.trim().toLowerCase()
    return liveLogs.filter((log) => {
      if (logLevel === 'warning' && log.level >= 8) return false
      if (logLevel === 'error' && log.level < 8) return false
      if (term && !log.payload.toLowerCase().includes(term)) return false
      return true
    })
  }, [liveLogs, logFilter, logLevel])

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t('nav.alerts')}</h1>
        <p className="text-sm text-muted-foreground mt-1">{t('alerts.pageDescription')}</p>
      </div>

      <AlertBriefingAction />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 card-stagger">
        <Card className="border-border bg-card card-enter">
          <CardHeader className="p-4 pb-2">
            <CardDescription className="text-xs flex items-center justify-between">
              <span>{t('alerts.ruleAlertsCard')}</span>
              <BellRing className="w-4 h-4 text-status-error" />
            </CardDescription>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <div className="text-2xl font-bold font-mono text-status-error">
              {verified ? ruleAlerts.length : '—'}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {verified
                ? t('alerts.unackedCount', { count: ruleAlerts.filter((a) => !a.acked).length })
                : t('alerts.unverified')}
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card card-enter">
          <CardHeader className="p-4 pb-2">
            <CardDescription className="text-xs flex items-center justify-between">
              <span>{t('alerts.deadLetterQueue')}</span>
              <AlertOctagon className="w-4 h-4 text-status-error" />
            </CardDescription>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <div className="text-2xl font-bold font-mono text-status-error">
              {queue && !queueError ? queue.failed_writes.length : '—'}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {t(queueError ? 'alerts.unverified' : 'alerts.retriesExhausted')}
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card card-enter">
          <CardHeader className="p-4 pb-2">
            <CardDescription className="text-xs flex items-center justify-between">
              <span>{t('alerts.alertRulesConfigured')}</span>
              <Bell className="w-4 h-4 text-status-warning" />
            </CardDescription>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <div className="text-2xl font-bold font-mono text-status-warning">
              {alertRuleCount ?? '—'}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {alertRuleCount !== null ? (
                t('alerts.activeAlarmTriggers')
              ) : rules.isPending ? (
                t('common.loading')
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void rules.refetch()}
                  disabled={rules.isFetching}
                >
                  {t('alerts.retryRules')}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-border bg-card card-enter">
          <CardHeader className="p-4 pb-2">
            <CardDescription className="text-xs flex items-center justify-between">
              <span>{t('alerts.systemErrorStream')}</span>
              <ShieldAlert className="w-4 h-4 text-primary" />
            </CardDescription>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            {/* The big number is the bounded feed's watermark (cap
             * MAX_ALERT_EVENTS), not a lifetime total or a rate — the
             * caption says "of the last N" so it can't read as one. */}
            <div className="text-2xl font-bold font-mono text-foreground">{liveLogs.length}</div>
            <div className="text-xs text-muted-foreground mt-1">
              {t('alerts.errorStreamKpi', {
                count: liveLogs.length,
                max: MAX_ALERT_EVENTS,
              })}
            </div>
          </CardContent>
        </Card>
      </div>

      <RuleAlertCard />

      <DeadLetterReplayList
        deadLetters={queue?.failed_writes ?? []}
        dataUpdatedAt={queue ? dataUpdatedAt : undefined}
        commandRetryCount={queue?.command_retry_count}
        isLoading={isPending}
        isError={queueError}
        error={error}
        isFetching={isFetching}
        onRefresh={() => refetch()}
      />

      <Card className="border-border bg-card card-enter">
        <CardHeader className="p-4 flex flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-status-warning" />
              <span>{t('alerts.realtimeWarning')}</span>
            </CardTitle>
            <CardDescription className="text-xs">{t('alerts.realtimeWarningDesc')}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2 [&>button]:whitespace-normal [&>button]:h-auto [&>button]:min-h-8">
            <Button
              variant="outline"
              size="sm"
              onClick={toggleSound}
              aria-pressed={soundEnabled}
              className="h-8 text-xs"
            >
              {soundEnabled ? (
                <Bell className="w-3.5 h-3.5 mr-1" />
              ) : (
                <BellOff className="w-3.5 h-3.5 mr-1" />
              )}
              <span>{t(soundEnabled ? 'alerts.soundOn' : 'alerts.soundOff')}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={toggleWarnSound}
              aria-pressed={warnSoundEnabled}
              className="h-8 text-xs"
            >
              {warnSoundEnabled ? (
                <Bell className="w-3.5 h-3.5 mr-1" />
              ) : (
                <BellOff className="w-3.5 h-3.5 mr-1" />
              )}
              <span>{t('alerts.warningSound')}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={toggleNotifications}
              aria-pressed={notifEnabled}
              className={cn(
                'h-8 text-xs',
                notifBlocked &&
                  'text-status-warning border-status-warning/50 hover:text-status-warning',
              )}
              title={notifBlocked ? t('alerts.notificationsBlocked') : undefined}
            >
              {notifEnabled && !notifBlocked ? (
                <BellRing className="w-3.5 h-3.5 mr-1" />
              ) : (
                <BellOff className="w-3.5 h-3.5 mr-1" />
              )}
              <span>
                {notifBlocked
                  ? t('alerts.notificationsBlocked')
                  : t(notifEnabled ? 'alerts.notificationsOn' : 'alerts.notificationsOff')}
              </span>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-4 pt-0">
          <div className="flex flex-col sm:flex-row items-center gap-2 mb-3">
            <div className="relative flex-1 w-full">
              <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
              <Input
                aria-label={t('alerts.filterPlaceholder')}
                placeholder={t('alerts.filterPlaceholder', {
                  defaultValue: 'Filter by content…',
                })}
                value={logFilter}
                onChange={(e) => setLogFilter(e.target.value)}
                className="pl-9 h-9 text-xs"
              />
            </div>
            <Select
              value={logLevel}
              onValueChange={(v) => setLogLevel(v as 'all' | 'warning' | 'error')}
            >
              <SelectTrigger className="w-[10rem] shrink-0" aria-label={t('alerts.levelFilter')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t('alerts.levelAll', { defaultValue: 'All levels' })}
                </SelectItem>
                <SelectItem value="warning">
                  {t('alerts.levelWarning', { defaultValue: 'Warning' })}
                </SelectItem>
                <SelectItem value="error">
                  {t('alerts.levelError', { defaultValue: 'Error' })}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {liveLogs.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {t('alerts.noEvents')}
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground">
              {t('alerts.noMatchingEvents', {
                defaultValue: 'No events match the current filter',
              })}
            </div>
          ) : (
            <div className="space-y-2 max-h-[60vh] overflow-y-auto font-mono text-xs">
              {filteredLogs.map((log: LogEvent) => {
                // Relative age with the full time on hover — a
                // yesterday-frozen event must not read as just-emitted.
                const ts = formatRelativeTime(log.timestamp, t)
                return (
                  <div
                    key={`${log.timestamp}-${log.level}-${log.type}-${log.payload.slice(0, 20)}`}
                    className={`p-2.5 rounded border flex items-start space-x-2 transition-colors hover:bg-muted/30 ${
                      log.level >= 8
                        ? 'border-status-error/30 bg-status-error/10 text-status-error'
                        : 'border-status-warning/30 bg-status-warning/10 text-status-warning'
                    }`}
                  >
                    <span
                      title={ts.full}
                      className={cn(
                        'text-xs shrink-0 mt-0.5 font-mono',
                        ts.dim ? 'opacity-40' : 'opacity-75',
                      )}
                    >
                      {ts.text}
                    </span>
                    <Badge variant="outline" className="text-xs py-0 h-5 uppercase shrink-0">
                      {log.type ||
                        (log.level >= 8 ? t('alerts.logLevelError') : t('alerts.logLevelWarn'))}
                    </Badge>
                    <span className="break-all">{log.payload}</span>
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
