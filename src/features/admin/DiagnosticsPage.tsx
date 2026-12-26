import { Gauge, RefreshCw } from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { useMetrics } from '@/api/hooks'
import { DiagnosticsCounterTables } from '@/components/admin/DiagnosticsCounterTables'
import { EventLogTerminal } from '@/components/admin/EventLogTerminal'
import { InstanceHealthBar } from '@/components/admin/InstanceHealthBar'
import { OfflineBufferMetric } from '@/components/admin/OfflineBufferMetric'
import { PprofDownloads } from '@/components/admin/PprofDownloads'
import { RealtimeStreamsPanel } from '@/components/admin/RealtimeStreamsPanel'
import { type AnchorSection, SectionAnchorNav } from '@/components/admin/SectionAnchorNav'
import { WriteHistoryTable } from '@/components/admin/WriteHistoryTable'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import {
  estimateQuantile,
  extractHistograms,
  type Histogram,
  type HistogramBucket,
  parsePrometheusMetrics,
} from '@/lib/prometheus'
import { formatNumber } from '@/lib/utils'

const METRICS_AUTO_REFRESH_MS = 12_000

// In-page table of contents — one chip per section, in reading
// order. The labels mirror the section cards below.
const ANCHOR_SECTIONS: readonly AnchorSection[] = [
  { id: 'diagnostics-health', labelKey: 'diagnostics.navHealth' },
  { id: 'diagnostics-streams', labelKey: 'diagnostics.navStreams' },
  { id: 'diagnostics-terminal', labelKey: 'diagnostics.navTerminal' },
  { id: 'diagnostics-metrics', labelKey: 'diagnostics.navMetrics' },
  { id: 'diagnostics-writes', labelKey: 'diagnostics.navWrites' },
  { id: 'diagnostics-advanced', labelKey: 'diagnostics.navAdvanced' },
]

const fmtNum = (v: number | null, fallback: string = '—'): string =>
  v === null ? fallback : formatNumber(v)

const fmtSec = (v: number | null, fallback: string = '—'): string => {
  if (v === null) return fallback
  if (v < 1) return `${(v * 1000).toFixed(2)}ms`
  return `${v.toFixed(3)}s`
}

/** Interval counts are the differences between successive cumulative buckets. */
const HistogramBars: React.FC<{
  buckets: HistogramBucket[]
  barClass: string
}> = ({ buckets, barClass }) => {
  const { items, maxCount } = useMemo(() => {
    let prev = 0
    let maxCount = 1
    const items = buckets.map((b) => {
      const count = b.count - prev
      prev = b.count
      maxCount = Math.max(maxCount, count)
      return { le: b.le, count }
    })
    return { items, maxCount }
  }, [buckets])

  if (items.length === 0) return null

  return (
    <div className="mt-2 space-y-1">
      {items.map((item, i) => {
        const widthPct = (item.count / maxCount) * 100
        const finite = Number.isFinite(item.le)
        return (
          <div key={item.le} className="font-mono text-xs">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="text-muted-foreground">
                {i > 0 && `> ${fmtSec(items[i - 1].le)}${finite ? ' · ' : ''}`}
                {finite ? `≤ ${fmtSec(item.le)}` : i === 0 && '∞'}
              </span>
              <span>{fmtNum(item.count)}</span>
            </div>
            <div className="h-1.5 rounded-sm bg-muted/70 overflow-hidden" aria-hidden="true">
              <div
                className={`meter-fill h-full rounded-sm ${barClass}`}
                style={{ transform: `scaleX(${widthPct / 100})` }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}

const HistTile: React.FC<{
  label: string
  metric: string
  histogram?: Histogram
  accent: string
  barClass: string
}> = ({ label, metric, histogram, accent, barClass }) => {
  const { t } = useTranslation()
  const na = t('diagnostics.notAvailable')
  const { count = null, sum = null, buckets = [] } = histogram ?? {}
  const avg = count !== null && count > 0 && sum !== null ? sum / count : null
  const lastFinite = buckets.at(-1)?.le === Infinity ? buckets.at(-2) : buckets.at(-1)
  const quantile = (q: number) => {
    if (count === null || !lastFinite) return na
    if (q * count > lastFinite.count) return `> ${fmtSec(lastFinite.le)}`
    return fmtSec(estimateQuantile(buckets, count, q), na)
  }
  return (
    <div className="min-w-0 p-3 rounded-lg bg-muted/40 border border-border">
      <div className="text-xs text-muted-foreground font-semibold">{label}</div>
      <div className={`text-xl font-bold font-mono break-all mt-1 ${accent}`}>
        {fmtSec(avg, na)}
      </div>
      <div className="text-xs text-muted-foreground mt-1 font-mono">
        n={fmtNum(count, na)} · Σ={fmtSec(sum, na)}
      </div>
      <div className="text-xs text-muted-foreground mt-1 font-mono">
        {t('diagnostics.p50')}: {quantile(0.5)} · {t('diagnostics.p95')}: {quantile(0.95)} ·{' '}
        {t('diagnostics.p99')}: {quantile(0.99)}
      </div>
      <HistogramBars buckets={buckets} barClass={barClass} />
      <div className="text-xs text-muted-foreground mt-2 font-mono break-all">{metric}</div>
    </div>
  )
}

export const DiagnosticsPage: React.FC = () => {
  const { t } = useTranslation()

  // Deep links like /diagnostics?section=writes land on the write
  // history (HashRouter routes eat #anchors, so the jump is a query
  // param). Land directly; only explicit jumps within a page should scroll.
  const [searchParams] = useSearchParams()
  useEffect(() => {
    const target = searchParams.get('section')
    if (!target) return
    document
      .getElementById(`diagnostics-${target}`)
      ?.scrollIntoView({ behavior: 'instant', block: 'start' })
  }, [searchParams])

  // Auto-refresh toggle — when off, refetchInterval is disabled (false).
  const [autoRefresh, setAutoRefresh] = useState(true)

  // Metrics via TanStack Query.
  const {
    data: metricsRaw,
    isError: metricsUnavailable,
    refetch,
    isFetching: loadingMetrics,
  } = useMetrics(autoRefresh ? METRICS_AUTO_REFRESH_MS : false)
  const metrics = useMemo(
    () =>
      !metricsUnavailable && typeof metricsRaw === 'string'
        ? parsePrometheusMetrics(metricsRaw)
        : [],
    [metricsRaw, metricsUnavailable],
  )

  const metricsMap = useMemo(
    () =>
      new Map(
        metrics.filter((m) => Object.keys(m.labels).length === 0).map((m) => [m.name, m.value]),
      ),
    [metrics],
  )
  const histogramsMap = useMemo(() => extractHistograms(metrics), [metrics])
  const na = t('diagnostics.notAvailable')
  const goroutines = metricsMap.get('corec_goroutines') ?? na
  const heapAllocBytes = metricsMap.get('corec_mem_heap_alloc_bytes')
  const gcCount = metricsMap.get('corec_gc_count') ?? na
  const totalDropped = metricsMap.get('corec_dropped_total') ?? na
  const busDrops = (channel: string) =>
    metrics.find((m) => m.name === 'corec_databus_dropped_total' && m.labels.channel === channel)
      ?.value
  const drops = [
    [t('diagnostics.mainBus'), busDrops('main')],
    [t('diagnostics.priorityBus'), busDrops('priority')],
    [t('diagnostics.slowSubscribers'), metricsMap.get('corec_slow_subscriber_dropped_total')],
    [t('diagnostics.logEvents'), metricsMap.get('corec_log_dropped_total')],
  ] as const
  const driverReads = useMemo(
    () => metrics.filter((m) => m.name === 'corec_driver_read_total'),
    [metrics],
  )
  const transportPublishes = useMemo(
    () => metrics.filter((m) => m.name === 'corec_transport_published_total'),
    [metrics],
  )

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t('diagnostics.title')}</h1>
        <p className="text-sm text-muted-foreground mt-1">{t('diagnostics.subtitle')}</p>
      </div>

      <SectionAnchorNav sections={ANCHOR_SECTIONS} />

      <section id="diagnostics-health" className="scroll-mt-24">
        <InstanceHealthBar />
      </section>

      {/* Live /traffic + /memory push tiles (WS, 1s) — compact; the
          Prometheus card below stays the deep-dive surface. */}
      <section id="diagnostics-streams" className="scroll-mt-24">
        <RealtimeStreamsPanel />
      </section>

      <section id="diagnostics-terminal" className="scroll-mt-24">
        <EventLogTerminal />
      </section>

      {/* Prometheus metrics: runtime tiles + latency histograms + the
          per-driver/per-transport counter tables, one jump target. */}
      <section id="diagnostics-metrics" className="scroll-mt-24 space-y-5">
        <Card className="border-border bg-card">
          <CardHeader className="p-4 flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-sm font-semibold flex items-center space-x-2">
                <Gauge className="w-4 h-4 text-primary" />
                <span>{t('diagnostics.runtimeMetrics')}</span>
              </CardTitle>
              <CardDescription className="text-xs">{t('diagnostics.metricsDesc')}</CardDescription>
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                <Switch
                  checked={autoRefresh}
                  onCheckedChange={setAutoRefresh}
                  aria-label={t('diagnostics.autoRefresh', { defaultValue: 'Auto-refresh' })}
                />
                <span>{t('diagnostics.autoRefresh', { defaultValue: 'Auto-refresh' })}</span>
              </label>
              <Button
                variant="outline"
                size="sm"
                onClick={() => refetch()}
                disabled={loadingMetrics}
                className="h-8 text-xs"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 mr-1.5 ${loadingMetrics ? 'animate-spin' : ''}`}
                />
                <span>{t('common.refresh')}</span>
              </Button>
            </div>
          </CardHeader>

          <CardContent className="p-4 pt-0">
            {metricsUnavailable && (
              <p role="status" className="mb-2 text-sm text-status-error">
                {t('diagnostics.metricsUnavailable')}
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <div className="min-w-0 overflow-hidden p-3 rounded-lg bg-muted/40 border border-border text-center">
                <div className="text-xs text-muted-foreground uppercase font-semibold">
                  {t('diagnostics.goroutines')}
                </div>
                <div className="text-xl font-bold font-mono break-all text-primary mt-1">
                  {goroutines}
                </div>
              </div>
              <div className="min-w-0 overflow-hidden p-3 rounded-lg bg-muted/40 border border-border text-center">
                <div className="text-xs text-muted-foreground uppercase font-semibold">
                  {t('diagnostics.heapAllocated')}
                </div>
                <div className="text-xl font-bold font-mono break-words text-primary mt-1">
                  {heapAllocBytes === undefined
                    ? na
                    : `${(heapAllocBytes / (1024 * 1024)).toFixed(1)} MiB`}
                </div>
              </div>
              <div className="min-w-0 overflow-hidden p-3 rounded-lg bg-muted/40 border border-border text-center">
                <div className="text-xs text-muted-foreground uppercase font-semibold">
                  {t('diagnostics.gcCycles')}
                </div>
                <div className="text-xl font-bold font-mono break-all text-primary mt-1">
                  {gcCount}
                </div>
              </div>
              <OfflineBufferMetric metrics={metrics} />
              <div className="min-w-0 overflow-hidden p-3 rounded-lg bg-muted/40 border border-border text-center">
                <div className="text-xs text-muted-foreground uppercase font-semibold">
                  {t('dashboard.dropped')}
                </div>
                <div className="text-xl font-bold font-mono break-all text-status-error mt-1">
                  {totalDropped}
                </div>
              </div>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">{t('dashboard.internalDropsHint')}</p>
            <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {drops.map(([label, value]) => (
                <div key={label} className="flex gap-1.5">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-mono">{fmtNum(value ?? null, na)}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>

        <Card className="border-border bg-card">
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-sm font-semibold">
              {t('diagnostics.latencyDataAge')}
            </CardTitle>
            <CardDescription className="text-xs">{t('diagnostics.histogramDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="p-4 pt-0">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              <HistTile
                label={t('diagnostics.readLatency')}
                metric="corec_read_latency_seconds"
                histogram={histogramsMap.get('corec_read_latency_seconds')}
                accent="text-primary"
                barClass="bg-primary"
              />
              <HistTile
                label={t('diagnostics.publishLatency')}
                metric="corec_publish_latency_seconds"
                histogram={histogramsMap.get('corec_publish_latency_seconds')}
                accent="text-status-running"
                barClass="bg-status-running"
              />
              <HistTile
                label={t('diagnostics.httpRequests')}
                metric="corec_http_request_duration_seconds"
                histogram={histogramsMap.get('corec_http_request_duration_seconds')}
                accent="text-status-queued"
                barClass="bg-status-queued"
              />
              <HistTile
                label={t('diagnostics.dataAge')}
                metric="corec_data_age_seconds"
                histogram={histogramsMap.get('corec_data_age_seconds')}
                accent="text-status-warning"
                barClass="bg-status-warning"
              />
            </div>
          </CardContent>
        </Card>

        {/* Per-driver/per-transport counters — extracted; rows link to the
             entity detail pages */}
        <DiagnosticsCounterTables
          driverReads={driverReads}
          transportPublishes={transportPublishes}
        />
      </section>

      <section id="diagnostics-writes" className="scroll-mt-24">
        <WriteHistoryTable />
      </section>

      <PprofDownloads />
    </div>
  )
}
