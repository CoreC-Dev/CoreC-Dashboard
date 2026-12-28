import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/react-virtual'
import { AlertCircle, ArrowDown, ArrowUp, ChevronsUpDown, FilterX, RefreshCw } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TAG_GRID, TagRow } from '@/components/monitor/TagRow'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { TableSkeleton } from '@/components/ui/page-skeleton'
import type { TagInventory } from '@/lib/tagInventory'

interface TagTableProps {
  tags: TagInventory
  order: readonly number[]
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
  tags,
  order,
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
  const virtual = order.length > 60
  const { keys, positions, readings } = tags
  const getItemKey = useCallback((index: number) => keys[order[index]], [keys, order])
  // A live sort can move the focused disclosure outside the viewport in a single frame.
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const focusedIndex = useMemo(() => {
    const position = focusedKey === null ? undefined : positions.get(focusedKey)
    return position === undefined ? -1 : order.indexOf(position)
  }, [focusedKey, positions, order])
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range)
      if (focusedIndex >= 0 && focusedIndex < indexes[0]) indexes.unshift(focusedIndex)
      else if (focusedIndex > indexes[indexes.length - 1]) indexes.push(focusedIndex)
      return indexes
    },
    [focusedIndex],
  )
  const rows = useVirtualizer<HTMLElement, HTMLTableSectionElement>({
    enabled: virtual,
    count: order.length,
    getScrollElement: () => scrollEl,
    getItemKey,
    rangeExtractor,
    estimateSize: () => 96,
    overscan: 8,
  })
  const renderRow = (index: number) => {
    const { point, flashTick } = readings[order[index]]
    const key = getItemKey(index)
    return (
      <tbody
        key={key}
        data-index={index}
        onFocus={() => setFocusedKey(key)}
        onBlur={() => setFocusedKey(null)}
        ref={virtual ? rows.measureElement : undefined}
        className="block"
      >
        <TagRow
          point={point}
          now={now}
          flashTick={flashTick}
          details={expandedKey === key ? details : null}
          onToggle={onToggleDetails}
        />
      </tbody>
    )
  }
  const renderRows = () => {
    if (!virtual) return order.map((_, index) => renderRow(index))
    const bodies: ReactNode[] = []
    let end = 0
    const gapTo = (start: number) => {
      if (start > end)
        bodies.push(
          <tbody
            key={`gap-${end}`}
            aria-hidden
            className="block"
            style={{ height: start - end }}
          />,
        )
    }
    for (const item of rows.getVirtualItems()) {
      gapTo(item.start)
      bodies.push(renderRow(item.index))
      end = item.end
    }
    gapTo(rows.getTotalSize())
    return bodies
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
            {order.length === 0 && (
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
            {renderRows()}
          </table>
        </section>
      )}
    </Card>
  )
}
