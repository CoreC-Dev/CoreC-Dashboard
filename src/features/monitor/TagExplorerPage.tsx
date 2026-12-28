import { Activity, Send, Sparkles } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router-dom'
import { useDrivers, useTagSnapshot } from '@/api/hooks'
import { commandLabel } from '@/components/admin/WriteConfirmation'
import { WriteHistoryLink } from '@/components/admin/WriteHistoryLink'
import { TagFreshness } from '@/components/monitor/TagFreshness'
import { TagTable } from '@/components/monitor/TagTable'
import { TagToolbar } from '@/components/monitor/TagToolbar'
import { TagTrendPanel } from '@/components/monitor/TagTrendPanel'
import { TagWriteDialog } from '@/components/monitor/TagWriteDialog'
import { Button } from '@/components/ui/button'
import { useTagExplorerStream } from '@/hooks/useTagExplorerStream'
import { useFilteredTags, useTagFilters } from '@/hooks/useTagFilters'
import { useTagWrite } from '@/hooks/useTagWrite'
import { useTagWriteAccess } from '@/hooks/useTagWriteAccess'
import { instancePaths } from '@/lib/instancePaths'
import { isNumericType, TAG_SNAPSHOT_POLL_MS, tagKey, trendSample } from '@/lib/tagExplorer'
import { readingFor } from '@/lib/tagInventory'
import { useConnectionStore } from '@/stores/connectionStore'
import { useInstanceStore } from '@/stores/instanceStore'
import type { DataPoint, DriverStatus } from '@/types/models'

const noDrivers: DriverStatus[] = []

export function TagExplorerPage() {
  const { t } = useTranslation()
  const { id } = useParams<{ id: string }>()
  const paths = instancePaths(id)
  const name = useInstanceStore((state) => id && state.getInstance(id)?.name)
  const connected = useConnectionStore((state) => state.isConnected)
  const {
    data: snapshot,
    refetch,
    dataUpdatedAt,
    isFetching,
    isLoading,
    isError,
    error,
  } = useTagSnapshot()
  const refresh = useCallback(() => {
    void refetch()
  }, [refetch])
  const driverQuery = useDrivers()
  const drivers = driverQuery.data?.drivers ?? noDrivers
  const filters = useTagFilters()
  const [discoveryNotice, setDiscoveryNotice] = useState<number | null>(null)
  useEffect(() => {
    if (discoveryNotice === null) return
    const timer = window.setTimeout(() => setDiscoveryNotice(null), 8000)
    return () => window.clearTimeout(timer)
  }, [discoveryNotice])

  const {
    tags,
    stream,
    trendSamples,
    setTrendSamples,
    discardPendingTrend,
    trendTag,
    setTrendTag,
    trendPaused,
    setTrendPaused,
  } = useTagExplorerStream({
    snapshot,
    selectedDriver: filters.selectedDriver,
    allDrivers: !filters.selectedDriver,
    onTagsDiscovered: setDiscoveryNotice,
    onReconnect: () => {
      if (connected) void refetch()
    },
  })
  useEffect(() => {
    if (!connected) return
    const timer = window.setInterval(() => {
      void refetch()
    }, TAG_SNAPSHOT_POLL_MS)
    return () => window.clearInterval(timer)
  }, [connected, refetch])

  const { choices, ...table } = useFilteredTags(tags, drivers, filters)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const toggleDetails = useCallback(
    (key: string) => setExpandedKey((prev) => (prev === key ? null : key)),
    [],
  )
  const selected = expandedKey ? readingFor(tags, expandedKey)?.point : undefined
  const blocked = useTagWriteAccess(
    id,
    selected,
    drivers,
    !!snapshot?.complete && !isError && !driverQuery.isError,
  )
  const write = useTagWrite(id)
  const noData = tags.readings.length === 0
  const showError = noData && (isError || (!connected && !snapshot))
  const countUnknown = noData && (!snapshot?.complete || isError)
  const openTrend = (point: DataPoint) => {
    discardPendingTrend()
    setTrendTag(point)
    const sample = trendSample(point)
    setTrendSamples(sample ? [sample] : [])
  }
  const closeTrend = () => {
    discardPendingTrend()
    setTrendTag(null)
    setTrendSamples([])
    setTrendPaused(false)
  }

  return (
    <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">{t('nav.tags')}</h1>
        <p className="text-sm text-muted-foreground">
          {t('tags.instance')}: {name && `${name} · `}
          {id} · {t('tags.explorerDesc')}
        </p>
      </header>
      <TagFreshness
        stream={stream}
        updatedAt={dataUpdatedAt}
        snapshotFailed={isError && !showError}
        partial={snapshot?.complete === false}
      />
      <TagToolbar
        {...filters}
        {...choices}
        filteredCount={countUnknown ? null : table.order.length}
        isFetching={isFetching}
        onRefresh={refresh}
      />
      {discoveryNotice !== null && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-status-running/30 px-4 py-2 text-sm"
        >
          <Sparkles className="size-4 shrink-0" aria-hidden />
          {t('tags.newTagsDiscovered', { count: discoveryNotice })}
        </div>
      )}
      {write.result && !write.selectedTagForWrite && (
        <div role="status" className="space-y-1 rounded-xl border p-3 text-sm">
          <strong>{write.result.message}</strong>
          <p className="whitespace-pre-wrap font-mono">{commandLabel(write.result.command)}</p>
          <WriteHistoryLink command={write.result.command} />
        </div>
      )}
      <TagTable
        {...table}
        tags={tags}
        expandedKey={expandedKey}
        onToggleDetails={toggleDetails}
        showLoading={isLoading && noData}
        incomplete={countUnknown}
        showError={showError}
        error={error}
        isFetching={isFetching}
        onRetry={refresh}
        onClearFilters={filters.onClearFilters}
        details={
          selected && (
            <>
              <div>
                {t('tags.instance')}: {name && `${name} · `}
                {id}
              </div>
              <div>
                {t('common.group')}: {selected.group || '—'} · {t('common.type')}: {selected.type}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isNumericType(selected.type) && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-auto min-h-10 gap-1 whitespace-normal"
                    onClick={() => openTrend(selected)}
                  >
                    <Activity className="size-4 shrink-0" aria-hidden />
                    {t('tags.openTrend')}
                  </Button>
                )}
                {paths && (
                  <Link className="py-2 text-primary underline" to={paths.driver(selected.driver)}>
                    {t('tags.openDriver')}
                  </Link>
                )}
                {blocked ? (
                  <span className="text-sm text-muted-foreground">{blocked}</span>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-auto min-h-10 gap-1 whitespace-normal"
                    onClick={() => write.openWrite(selected)}
                  >
                    <Send className="size-4 shrink-0" aria-hidden />
                    {t('tags.write')}
                  </Button>
                )}
              </div>
            </>
          )
        }
      />
      {trendTag && (
        <TagTrendPanel
          instanceId={id}
          trendTag={trendTag}
          trendLivePoint={readingFor(tags, tagKey(trendTag))?.point ?? null}
          trendSamples={trendSamples}
          trendPaused={trendPaused}
          onTogglePause={() => setTrendPaused((p) => !p)}
          onClose={closeTrend}
        />
      )}
      <TagWriteDialog write={write} />
    </div>
  )
}
