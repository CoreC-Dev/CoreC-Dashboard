import { useVirtualizer } from '@tanstack/react-virtual'
import { AlertCircle, ArrowDown, ArrowUp, ChevronsUpDown, FilterX, RefreshCw } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TAG_GRID, TagRow } from '@/components/monitor/TagRow'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TableSkeleton } from '@/components/ui/page-skeleton'
import { tagKey } from '@/lib/tagExplorer'
import type { DataPoint } from '@/types/models'

interface TagTableProps {
  filteredTags: DataPoint[]
  flashTick: Record<string, number>
  expandedKey: string | null
  onToggleDetails: (key: string) => void
  details: ReactNode
  sortKey: 'tag' | 'timestamp' | null
  sortDir: 'asc' | 'desc'
  onToggleSort: (key: 'tag' | 'timestamp') => void
  showLoading: boolean
  incomplete?: boolean
  showError: boolean
  error: unknown
  isFetching: boolean
  onRetry: () => void
  hasActiveFilters: boolean
  onClearFilters: () => void
}

export function TagTable({
  filteredTags,
  flashTick,
  expandedKey,
  onToggleDetails,
  details,
  sortKey,
  sortDir,
  onToggleSort,
  showLoading,
  incomplete,
  showError,
  error,
  isFetching,
  onRetry,
  hasActiveFilters,
  onClearFilters,
}: TagTableProps) {
  const { t } = useTranslation()
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  // Measure each point together with its disclosure. Normal flow between the
  // spacers keeps wrapped readings from overlapping, even before measurement.
  const virtual = filteredTags.length > 60
  const getItemKey = useCallback((index: number) => tagKey(filteredTags[index]), [filteredTags])
  const rows = useVirtualizer<HTMLElement, HTMLTableSectionElement>({
    enabled: virtual,
    count: filteredTags.length,
    getScrollElement: () => scrollEl,
    getItemKey,
    estimateSize: () => 96,
    overscan: 8,
  })
  const items = rows.getVirtualItems()
  const above = items[0]?.start ?? 0
  const below = virtual ? Math.max(0, rows.getTotalSize() - (items.at(-1)?.end ?? 0)) : 0
  const renderRow = (index: number) => {
    const point = filteredTags[index]
    const key = tagKey(point)
    return (
      <tbody
        key={key}
        data-index={index}
        ref={virtual ? rows.measureElement : undefined}
        className="block"
      >
        <TagRow
          point={point}
          now={now}
          flashTick={flashTick[key] ?? 0}
          details={expandedKey === key ? details : null}
          onToggle={onToggleDetails}
        />
      </tbody>
    )
  }
  const sortHeader = (key: 'tag' | 'timestamp', label: string) => {
    const active = sortKey === key
    const Icon = !active ? ChevronsUpDown : sortDir === 'asc' ? ArrowUp : ArrowDown
    return (
      <th
        scope="col"
        aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
      >
        <button
          type="button"
          onClick={() => onToggleSort(key)}
          className="flex min-h-9 items-center gap-1 text-left hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
          <Icon aria-hidden className="size-3.5 shrink-0" />
        </button>
      </th>
    )
  }

  return (
    <Card className="@container min-w-0 overflow-hidden border-border bg-card">
      {showLoading ? (
        <TableSkeleton rows={10} />
      ) : showError ? (
        <div className="space-y-3 px-3 py-10 text-center" role="alert">
          <AlertCircle className="mx-auto size-8 text-status-error" />
          <div className="text-sm font-semibold">{t('tags.snapshotFailed')}</div>
          {error instanceof Error && error.message && (
            <div className="mx-auto max-w-md break-all font-mono text-xs text-status-error">
              {error.message}
            </div>
          )}
          <Button variant="outline" size="sm" onClick={onRetry} disabled={isFetching}>
            <RefreshCw className={`mr-1.5 size-3.5 ${isFetching ? 'animate-spin' : ''}`} />
            {t('common.retry')}
          </Button>
        </div>
      ) : (
        <section
          aria-label={t('tags.tagsLabel')}
          ref={setScrollEl}
          className="max-h-[70vh] overflow-auto scroll-pt-14"
        >
          <table className="block w-full min-w-0 text-left text-xs">
            <caption className="sr-only">{t('tags.tagsLabel')}</caption>
            <thead className="sticky top-0 z-10 block border-b border-border bg-muted font-semibold text-muted-foreground">
              <tr
                className={`${TAG_GRID} flex flex-wrap items-center justify-between gap-x-3 px-3 py-1 [overflow-wrap:anywhere]`}
              >
                {sortHeader('tag', t('tags.colTag'))}
                <th scope="col" className="sr-only @min-[48rem]:not-sr-only">
                  {t('tags.colValue')}
                </th>
                <th scope="col" className="sr-only @min-[48rem]:not-sr-only">
                  {t('tags.colQuality')}
                </th>
                {sortHeader('timestamp', t('tags.colTimestamp'))}
                <th scope="col" className="sr-only text-right @min-[48rem]:not-sr-only">
                  {t('tags.colActions')}
                </th>
              </tr>
            </thead>
            {filteredTags.length === 0 && (
              <tbody className="block">
                <tr className="block">
                  <td colSpan={5} className="block py-10 text-center text-muted-foreground">
                    {incomplete ? (
                      t('tags.noReading')
                    ) : hasActiveFilters ? (
                      <div className="space-y-2">
                        <div>{t('tags.noMatch')}</div>
                        <Button variant="outline" size="sm" onClick={onClearFilters}>
                          <FilterX className="mr-1.5 size-3.5" />
                          {t('tags.clearFilters')}
                        </Button>
                      </div>
                    ) : (
                      t('tags.noTagsYet')
                    )}
                  </td>
                </tr>
              </tbody>
            )}
            {above > 0 && <tbody aria-hidden className="block" style={{ height: above }} />}
            {virtual
              ? items.map(({ index }) => renderRow(index))
              : filteredTags.map((_, index) => renderRow(index))}
            {below > 0 && <tbody aria-hidden className="block" style={{ height: below }} />}
          </table>
        </section>
      )}
    </Card>
  )
}
