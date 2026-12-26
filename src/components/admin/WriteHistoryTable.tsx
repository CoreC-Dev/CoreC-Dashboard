import { History, RefreshCw } from 'lucide-react'
import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { useInRouterContext, useSearchParams } from 'react-router-dom'
import { useWriteHistory } from '@/api/hooks'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { TableSkeleton } from '@/components/ui/page-skeleton'
import { cn } from '@/lib/cn'

/**
 * WriteHistoryTable — the write operation audit trail (GET /write/history):
 * every tag write recorded by CoreC, forward REST API writes and reverse
 * stream ("command") writes alike, newest-first (server cap:
 * writeAuditCapacity).
 *
 * Failed entries expand their error text as a full-width sub-row, styled
 * like the dead-letter/AlertsPage failure rows (bg-status-error/5) so the
 * two write-diagnostics surfaces read consistently.
 *
 * Rows are capped client-side at MAX_VISIBLE_ROWS — bounded
 * DOM for unvirtualized lists.
 */
const MAX_VISIBLE_ROWS = 100

export function WriteHistoryTable() {
  return useInRouterContext() ? <FilteredHistory /> : <HistoryContent />
}

function FilteredHistory() {
  const [params, setParams] = useSearchParams()
  return (
    <HistoryContent
      params={params}
      clear={() => {
        const next = new URLSearchParams(params)
        for (const key of ['driver', 'tag', 'device', 'request_id']) next.delete(key)
        setParams(next)
      }}
    />
  )
}

function HistoryContent({ params, clear }: { params?: URLSearchParams; clear?: () => void }) {
  const { t } = useTranslation()
  const sourceLabels = {
    api: t('writeHistory.sourceApi'),
    'api-batch': t('writeHistory.sourceApiBatch'),
    command: t('writeHistory.sourceCommand'),
  }
  const driver = params?.get('driver') || undefined
  const tag = params?.get('tag') || undefined
  const device = params?.get('device')
  const request_id = params?.get('request_id') || undefined
  const filtered = !!(driver || tag || request_id)
  const { data, dataUpdatedAt, isLoading, isError, isFetching, refetch } = useWriteHistory({
    limit: MAX_VISIBLE_ROWS,
    driver,
    tag,
    request_id,
  })
  const writes = (data?.writes ?? []).filter(
    (row) =>
      (!driver || driver === row.driver) &&
      (!tag || tag === row.tag) &&
      (device == null || device === row.device) &&
      (!request_id || !row.request_id || row.request_id === request_id),
  )
  const exact = request_id && writes.some((w) => w.request_id === request_id)
  const visibleWrites = (exact ? writes.filter((w) => w.request_id === request_id) : writes).slice(
    0,
    MAX_VISIBLE_ROWS,
  )
  const more =
    (data?.writes.length ?? 0) > MAX_VISIBLE_ROWS ||
    data?.has_more ||
    (data?.total ?? 0) > (data?.count ?? 0)
  const oldest = visibleWrites.at(-1)?.timestamp
  const newest = visibleWrites[0]?.timestamp

  return (
    <Card className="border-border bg-card overflow-hidden">
      <CardHeader className="p-4 flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-sm font-semibold flex items-center space-x-2">
            <History className="w-4 h-4 text-primary" />
            <span>{t('writeHistory.title')}</span>
          </CardTitle>
          <CardDescription className="text-xs">{t('writeHistory.desc')}</CardDescription>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => refetch()}
          disabled={isFetching}
          className="h-8 text-xs"
        >
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isFetching ? 'animate-spin' : ''}`} />
          <span>{t('common.refresh')}</span>
        </Button>
      </CardHeader>

      <CardContent className="p-0">
        {filtered && (
          <div className="px-4 pb-3 text-xs [overflow-wrap:anywhere]">
            <code>
              {[driver, device, tag].filter(Boolean).join(' / ')} · {request_id}
            </code>
            <Button variant="ghost" size="sm" onClick={clear}>
              {t('writeHistory.clear')}
            </Button>
            <p>{t(exact ? 'writeHistory.exact' : 'writeHistory.approximate')}</p>
          </div>
        )}
        {isError && (
          <p role="alert" className="p-4 text-sm text-status-error">
            {t('write.stale', {
              time: dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleString() : '—',
            })}
          </p>
        )}
        {data && (
          <div className="px-4 pb-3 text-xs space-y-1">
            <p>
              {t('writeHistory.range', {
                limit: MAX_VISIBLE_ROWS,
                shown: visibleWrites.length,
                total: data.total ?? '—',
              })}{' '}
              ·{' '}
              {t(
                more
                  ? 'writeHistory.more'
                  : data.has_more === false
                    ? 'writeHistory.end'
                    : 'writeHistory.unspecified',
              )}
            </p>
            {oldest && newest && (
              <p>
                {new Date(oldest).toLocaleString()} — {new Date(newest).toLocaleString()}
              </p>
            )}
            <p>
              {t('writeHistory.capacity', { capacity: data.capacity ?? '—' })}{' '}
              {t(
                data.persistence_configured === undefined
                  ? 'writeHistory.storageUnknown'
                  : data.persistence_configured
                    ? 'writeHistory.storage'
                    : 'writeHistory.memory',
              )}
            </p>
          </div>
        )}
        {isLoading ? (
          <TableSkeleton rows={6} />
        ) : !data ? null : visibleWrites.length === 0 ? (
          <p className="p-4 text-sm">{t('writeHistory.empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-muted/50 border-b border-border uppercase font-semibold text-xs text-muted-foreground tracking-wider">
                <tr>
                  <th className="px-4 py-2">{t('common.timestamp')}</th>
                  <th className="px-4 py-2">{t('writeHistory.source')}</th>
                  <th className="px-4 py-2">{t('common.target')}</th>
                  <th className="px-4 py-2">{t('common.value')}</th>
                  <th className="px-4 py-2">{t('writeHistory.result')}</th>
                  <th className="px-4 py-2">{t('writeHistory.remote')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {visibleWrites.map((w, i) => (
                  <Fragment key={`${w.timestamp}-${w.driver}-${w.tag}-${i}`}>
                    <tr className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-2 whitespace-nowrap font-mono text-muted-foreground">
                        {new Date(w.timestamp).toLocaleString()}
                        {w.request_id && <code className="block">{w.request_id}</code>}
                      </td>
                      <td className="px-4 py-2">
                        <Badge
                          variant="outline"
                          className={cn(
                            'text-[10px] whitespace-nowrap px-2 py-0',
                            w.source === 'command'
                              ? 'border-violet-500/30 bg-violet-500/10 text-violet-600 dark:text-violet-400'
                              : 'border-status-queued/30 bg-status-queued/10 text-status-queued',
                          )}
                        >
                          {sourceLabels[w.source]}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 font-mono whitespace-nowrap">
                        <span className="font-semibold text-foreground">{w.driver}</span>
                        {w.device && <span className="text-muted-foreground">.{w.device}</span>}
                        <span className="text-foreground">.{w.tag}</span>
                      </td>
                      <td className="px-4 py-2 font-mono break-all">
                        {JSON.stringify(w.value)} · {t(w.raw ? 'write.raw' : 'write.engineering')}
                        <span className="text-muted-foreground ml-1">({w.type})</span>
                      </td>
                      <td className="px-4 py-2">
                        {w.outcome_unknown ? (
                          <Badge variant="warning" className="whitespace-nowrap px-2 py-0">
                            {t('writeHistory.unknown')}
                          </Badge>
                        ) : w.success ? (
                          <Badge variant="success" className="text-[10px] px-2 py-0">
                            {t('writeHistory.success')}
                          </Badge>
                        ) : (
                          <Badge variant="error" className="text-[10px] px-2 py-0">
                            {t('writeHistory.failed')}
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-2 font-mono text-muted-foreground whitespace-nowrap">
                        {w.remote ?? '—'}
                      </td>
                    </tr>
                    {!w.success && (w.error || w.outcome_unknown) && (
                      <tr
                        className={w.outcome_unknown ? 'bg-status-warning/5' : 'bg-status-error/5'}
                      >
                        <td colSpan={6} className="px-4 py-1.5 text-xs [overflow-wrap:anywhere]">
                          {w.outcome_unknown && <p>{t('writeHistory.verify')}</p>}
                          {w.error && <code>{w.error}</code>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
