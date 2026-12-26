import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router-dom'
import { Attempts } from '@/components/admin/WriteConfirmation'
import { selectClass } from '@/components/admin/WriteControlParts'
import { WriteHistoryLink } from '@/components/admin/WriteHistoryLink'
import { ReceiptStatus, WriteReceipts } from '@/components/admin/WriteReceipts'
import {
  cleanCommandOf,
  DeadLetterReplayDialogs,
  dlqKeyOf,
  HideDeadLetters,
  type QueueSource,
} from '@/components/monitor/DeadLetterReplayDialogs'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useClearedDlqKeys } from '@/hooks/useClearedDlqKeys'
import { useWriteReceipts, useWriteRun } from '@/hooks/useWriteRun'
import { filterWriteDeadLetters } from '@/lib/deadLetterFilter'
import { instancePaths } from '@/lib/instancePaths'
import { writeErrorMessage } from '@/lib/writeValidation'
import { useConnectionStore } from '@/stores/connectionStore'
import type { DeadLetterEntry } from '@/types/models'

export const filterDeadLetters = filterWriteDeadLetters
const MAX_VISIBLE_DLQ = 100

interface DeadLetterReplayListProps {
  deadLetters: DeadLetterEntry[]
  isLoading: boolean
  isError: boolean
  error: unknown
  isFetching: boolean
  onRefresh: () => void
  dataUpdatedAt?: number
  commandRetryCount?: number
  source?: QueueSource
}

/** Alerts and field control use the same queue identity, confirmation and replay path. */
export function DeadLetterReplayList({
  deadLetters,
  isLoading,
  isError,
  isFetching,
  onRefresh,
  dataUpdatedAt,
  commandRetryCount,
  source,
}: DeadLetterReplayListProps) {
  const { t } = useTranslation()
  const paths = instancePaths(useParams().id)
  const alerts = !source
  const ingress = source === 'ingress'
  const isConnected = useConnectionStore((s) => s.isConnected)
  const { clearedDlqKeys, setClearedDlqKeys } = useClearedDlqKeys()
  const [search, setSearch] = useState('')
  const [driver, setDriver] = useState('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [invalid, setInvalid] = useState('')
  const stale = isError || !isConnected
  const run = useWriteRun(stale)
  const receipts = useWriteReceipts()
  const disabled = stale || isLoading || run.pending || !!run.approval
  const keyOf = (dl: DeadLetterEntry) => dlqKeyOf(dl, source)
  const active = deadLetters.filter((entry) => !clearedDlqKeys.has(keyOf(entry)))
  const filtered = filterDeadLetters(active, search, driver)
  const visible = filtered.slice(0, MAX_VISIBLE_DLQ)
  const staged = visible.filter((entry) => selected.has(keyOf(entry)))
  const placeholder = t(alerts ? 'alerts.searchDeadLetters' : 'write.searchDeadLetters')

  function replay(entries: DeadLetterEntry[], batch: boolean) {
    setInvalid('')
    try {
      void run.stage(entries.map(cleanCommandOf), batch, entries, entries.map(keyOf))
    } catch (error) {
      setInvalid(writeErrorMessage(error, t))
    }
  }

  return (
    <Card>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap justify-between gap-2 items-center">
          <CardTitle className="text-base">
            {t(
              alerts
                ? 'alerts.deadLetterControlQueue'
                : ingress
                  ? 'write.deadLetterTitleIngress'
                  : 'write.deadLetterTitle',
            )}
          </CardTitle>
          <Button
            variant="outline"
            size="sm"
            disabled={isFetching || !isConnected}
            onClick={onRefresh}
          >
            <RefreshCw className={isFetching ? 'animate-spin' : ''} />
            {t(stale ? 'common.retry' : 'common.refresh')}
          </Button>
        </div>
        <CardDescription>
          {t(ingress ? 'write.dlqSourceIngressDesc' : 'write.deadLetterDesc')} {t('write.once')}
        </CardDescription>
        {!ingress && (
          <p className="text-xs">{t('write.retryPolicy', { retries: commandRetryCount ?? '—' })}</p>
        )}
        <WriteHistoryLink />
        {stale && (
          <div role="alert" className="text-sm text-status-error">
            {t('write.stale', {
              time: dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleString() : '—',
            })}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading && <p role="status">{t('common.loading')}</p>}
        {!isLoading && !stale && deadLetters.length === 0 && <p>{t('write.noDeadLetters')}</p>}
        {active.length < deadLetters.length && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const next = new Set(clearedDlqKeys)
              for (const entry of deadLetters) next.delete(keyOf(entry))
              setClearedDlqKeys(next)
            }}
          >
            {t('write.restoreHidden', { count: deadLetters.length - active.length })}
          </Button>
        )}
        {active.length > 0 && (
          <>
            <div className="flex flex-wrap gap-2 items-center">
              <Input
                className="flex-1 min-w-40"
                aria-label={placeholder}
                placeholder={placeholder}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setSelected(new Set())
                }}
              />
              <select
                className={`${selectClass} w-auto max-w-full`}
                aria-label={t('alerts.driverFilter')}
                value={driver}
                onChange={(e) => {
                  setDriver(e.target.value)
                  setSelected(new Set())
                }}
              >
                <option value="all">{t('alerts.driverFilterAll')}</option>
                {[...new Set(active.map((entry) => entry.command.driver))].sort().map((name) => (
                  <option value={name} key={name}>
                    {name}
                  </option>
                ))}
              </select>
              <HideDeadLetters
                keys={visible.map(keyOf)}
                hide={(keys) => {
                  setClearedDlqKeys(new Set([...clearedDlqKeys, ...keys]))
                  setSelected(new Set())
                }}
              />
            </div>
            {!visible.length && (
              <p>{t(alerts ? 'alerts.noMatchingDeadLetters' : 'write.noMatchingDeadLetters')}</p>
            )}
            {visible.length < filtered.length && (
              <p>{t('common.showing', { shown: visible.length, total: filtered.length })}</p>
            )}
            {visible.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <label className="flex items-center gap-2">
                  <Checkbox
                    disabled={disabled}
                    checked={staged.length === visible.length}
                    onCheckedChange={(checked) =>
                      setSelected(new Set(checked ? visible.map(keyOf) : []))
                    }
                  />
                  {t('alerts.selectAllDeadLetters', { count: visible.length })}
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled || !staged.length}
                  onClick={() => replay(staged, true)}
                >
                  {t('alerts.replaySelected', { count: staged.length })}
                </Button>
              </div>
            )}
          </>
        )}
        {(invalid || run.error) && (
          <p role="alert" className="text-status-error text-sm">
            {invalid || run.error}
          </p>
        )}
        {run.pending && <p role="status">{t('common.loading')}</p>}
        <ul className="divide-y divide-border">
          {visible.map((entry) => {
            const key = keyOf(entry)
            const { command: cmd } = entry
            const recent = receipts.find((r) => r.replayKey === key)
            const tagUrl =
              paths &&
              `${paths.tagExplorer(cmd.driver, cmd.tag)}&device=${encodeURIComponent(cmd.device ?? '')}`
            return (
              <li
                key={key}
                className="flex flex-wrap items-start gap-3 py-3 text-sm [overflow-wrap:anywhere]"
              >
                <Checkbox
                  disabled={disabled}
                  aria-label={t('alerts.selectDeadLetter', {
                    tag: `${cmd.driver}/${cmd.device || '—'}/${cmd.tag}`,
                  })}
                  checked={selected.has(key)}
                  onCheckedChange={(checked) => {
                    const next = new Set(selected)
                    if (checked) next.add(key)
                    else next.delete(key)
                    setSelected(next)
                  }}
                />
                <div className="flex-1 min-w-40 space-y-1">
                  <p className="font-mono whitespace-pre-wrap">
                    [{cmd.driver}] {t('common.tag')}: {cmd.tag} = {JSON.stringify(cmd.value)}
                    {!alerts && ` (${cmd.type})`}
                  </p>
                  <div className="flex flex-wrap gap-x-3 text-xs">
                    <span>
                      {t('common.device')}: {cmd.device || '-'}
                    </span>
                    <span>{t(cmd.raw ? 'write.raw' : 'write.engineering')}</span>
                    <Attempts entry={entry} retries={commandRetryCount} />
                    <time>{new Date(entry.failed_at).toLocaleString()}</time>
                  </div>
                  <p className="text-xs text-status-error">{entry.error}</p>
                  {recent && (
                    <>
                      <span className="text-xs">{t('write.latestReplay')}</span>
                      <ReceiptStatus receipt={recent} />
                    </>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  {tagUrl && (
                    <Link className="text-primary hover:underline" to={tagUrl}>
                      {t('alerts.viewTag')}
                    </Link>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled}
                    onClick={() => replay([entry], false)}
                  >
                    {t('write.retry')}
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
        {alerts && <WriteReceipts replayOnly />}
        <DeadLetterReplayDialogs
          run={run}
          alerts={alerts}
          retries={commandRetryCount}
          onConfirmed={() => setSelected(new Set())}
        />
      </CardContent>
    </Card>
  )
}
