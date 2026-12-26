import { ArrowRightToLine, Download, Maximize2, Minimize2, Pause, Play } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TagQuality, TagTimestamp, TagValue } from '@/components/monitor/TagReading'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useTrendChart } from '@/hooks/useTrendChart'
import { isNumericType, MAX_TREND_SAMPLES, type TrendSample } from '@/lib/tagExplorer'
import type { DataPoint } from '@/types/models'

interface TagTrendPanelProps {
  trendTag: DataPoint
  trendLivePoint: DataPoint | null
  trendSamples: TrendSample[]
  trendPaused: boolean
  onTogglePause: () => void
  onClose: () => void
  instanceId?: string
}

function exportCsv(tag: string, samples: TrendSample[], mergedNote: string) {
  const header = `# ${mergedNote}\ntimestamp,datetime,value\n`
  const rows = samples
    .map((s) => `${s.time},${new Date(s.time * 1000).toISOString()},${s.value}`)
    .join('\n')
  const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `trend_${tag}_${Date.now()}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

export function TagTrendPanel({
  trendTag,
  trendLivePoint,
  onClose,
  instanceId,
  ...props
}: TagTrendPanelProps) {
  const { t } = useTranslation()
  const [fullscreen, setFullscreen] = useState(false)
  const origin = useRef<HTMLElement | null>(null)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        className={`grid-cols-1 [overflow-wrap:anywhere] ${fullscreen ? 'max-w-[96vw]' : 'max-w-2xl'}`}
        onOpenAutoFocus={() => {
          origin.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          origin.current?.focus()
        }}
      >
        <DialogHeader className="pr-7">
          <DialogTitle className="whitespace-pre-wrap font-mono">{trendTag.tag}</DialogTitle>
          <DialogDescription className="whitespace-pre-wrap">
            {instanceId && `${instanceId} / `}
            {trendTag.driver} / {trendTag.device || t('tags.noDevice')} · {trendTag.type}
          </DialogDescription>
        </DialogHeader>
        {trendLivePoint ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {t('tags.lastReading')}: <TagValue point={trendLivePoint} />
            <TagQuality point={trendLivePoint} />{' '}
            <TagTimestamp timestamp={trendLivePoint.timestamp} />
          </div>
        ) : (
          <p>{t('tags.noReading')}</p>
        )}
        {isNumericType(trendTag.type) ? (
          <TrendChart
            {...props}
            trendTag={trendTag}
            fullscreen={fullscreen}
            onFullscreen={() => setFullscreen((prev) => !prev)}
          />
        ) : (
          <p>{t('tags.noTrendData')}</p>
        )}
      </DialogContent>
    </Dialog>
  )
}

function TrendChart({
  trendTag,
  trendSamples,
  trendPaused,
  onTogglePause,
  fullscreen,
  onFullscreen,
}: Pick<TagTrendPanelProps, 'trendTag' | 'trendSamples' | 'trendPaused' | 'onTogglePause'> & {
  fullscreen: boolean
  onFullscreen: () => void
}) {
  const { t } = useTranslation()
  const { chartContainerRef, scrollToLive } = useTrendChart({ trendTag, trendSamples })
  const samples = useMemo(
    () => trendSamples.filter((s): s is Required<TrendSample> => s.value !== undefined),
    [trendSamples],
  )
  const values = samples.map((s) => s.value)
  const last = values.at(-1)
  const stats =
    last === undefined
      ? []
      : ([
          [t('tags.statCurrent'), last],
          [t('tags.statMin'), Math.min(...values)],
          [t('tags.statMax'), Math.max(...values)],
          [t('tags.statAvg'), values.reduce((acc, v) => acc + v / values.length, 0)],
        ] as const)
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span>{t('tags.liveTrend', { count: samples.length, max: MAX_TREND_SAMPLES })}</span>
        <div className="flex flex-wrap gap-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={onTogglePause}
            title={t(trendPaused ? 'tags.resume' : 'tags.pause')}
          >
            {trendPaused ? <Play className="size-4" /> : <Pause className="size-4" />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={scrollToLive}
            disabled={!samples.length}
            title={t('tags.backToLive')}
          >
            <ArrowRightToLine className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={!samples.length}
            title={t('tags.exportCsv')}
            onClick={() =>
              exportCsv(
                [trendTag.driver, trendTag.device, trendTag.tag].filter(Boolean).join('_'),
                samples,
                t('tags.csvMergedNote'),
              )
            }
          >
            <Download className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={onFullscreen}
            aria-pressed={fullscreen}
            title={t('tags.fullscreen')}
          >
            {fullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
          </Button>
        </div>
        {trendPaused && (
          <span className="font-semibold text-status-warning">{t('tags.pausedGapNote')}</span>
        )}
      </div>
      {stats.length > 0 && (
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {stats.map(([name, value]) => (
            <div
              className="min-w-0 rounded-md border bg-muted/30 p-2 text-center text-xs"
              key={name}
            >
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="font-mono font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div
        ref={chartContainerRef}
        className={`w-full min-w-0 ${fullscreen ? 'h-[60vh]' : 'h-[280px] md:h-[360px]'}`}
      />
    </>
  )
}
