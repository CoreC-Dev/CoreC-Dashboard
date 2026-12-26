import { ChevronDown } from 'lucide-react'
import { memo, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { TagQuality, TagTimestamp, TagValue } from '@/components/monitor/TagReading'
import { Button } from '@/components/ui/button'
import { tagKey } from '@/lib/tagExplorer'
import type { DataPoint } from '@/types/models'

export const TAG_GRID =
  '@min-[48rem]:grid @min-[48rem]:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.4fr)_7rem]'

export interface TagRowProps {
  point: DataPoint
  flashTick: number
  now: number
  details?: ReactNode
  onToggle: (key: string) => void
}

export const TagRow = memo(function TagRow({
  point,
  flashTick,
  now,
  details,
  onToggle,
}: TagRowProps) {
  const { t } = useTranslation()
  const detailsId = useId()
  const lastValue = useRef(point.value)
  const lastHighlight = useRef(-Infinity)
  const [highlight, setHighlight] = useState(0)
  const [flashDir, setFlashDir] = useState<'up' | 'down' | 'none'>('none')

  useEffect(() => {
    const prev = lastValue.current
    const next = point.value
    lastValue.current = next
    if (flashTick <= 0 || Object.is(prev, next)) {
      setFlashDir('none')
      return
    }
    const comparable =
      (typeof next === 'boolean' && typeof prev === 'boolean') ||
      (Number.isFinite(next) && Number.isFinite(prev))
    setFlashDir(comparable ? (Number(next) > Number(prev) ? 'up' : 'down') : 'none')
    // Keep the reading and direction live even when samples arrive in bursts.
    const time = performance.now()
    if (time - lastHighlight.current < 500) return
    lastHighlight.current = time
    setHighlight(flashTick)
  }, [flashTick, point.value])

  return (
    <>
      <tr
        className={`${TAG_GRID} relative flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-2.5 text-sm [overflow-wrap:anywhere] hover:bg-muted/30`}
      >
        <th
          scope="row"
          className="order-4 min-w-0 basis-[60%] grow text-left font-normal @min-[48rem]:order-none"
        >
          <bdi className="block whitespace-pre-wrap font-mono font-semibold">{point.tag}</bdi>
          <span className="text-xs text-muted-foreground">
            {t('common.driver')}: <bdi className="whitespace-pre-wrap">{point.driver}</bdi>
            {' / '}
            {t('common.device')}: <bdi className="whitespace-pre-wrap">{point.device || '—'}</bdi>
          </span>
        </th>
        <td className="relative min-w-0 max-w-full pr-4 text-base">
          <TagValue point={point} />
          {flashDir !== 'none' && (
            <span aria-hidden className="absolute right-0 top-1 text-xs text-primary">
              {flashDir === 'up' ? '▲' : '▼'}
            </span>
          )}
          {highlight > 0 && (
            <div
              key={highlight}
              aria-hidden
              className="reading-highlight pointer-events-none absolute inset-0 rounded bg-primary/10 opacity-0"
            />
          )}
        </td>
        <td className="min-w-0 text-xs">
          <TagQuality point={point} />
        </td>
        <td className="min-w-0 text-xs">
          <TagTimestamp timestamp={point.timestamp} now={now} />
        </td>
        <td className="order-5 ml-auto min-w-0 max-w-full">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={!!details}
            aria-controls={details ? detailsId : undefined}
            onClick={() => onToggle(tagKey(point))}
            className="h-auto min-h-9 max-w-full gap-1 whitespace-normal px-2 py-1 pointer-coarse:min-h-11"
          >
            {t('tags.details')}
            <span className="sr-only">
              {point.driver} / {point.device || '—'} / {point.tag}
            </span>
            <ChevronDown
              aria-hidden
              className={`size-4 shrink-0 transition-transform ${details ? 'rotate-180' : ''}`}
            />
          </Button>
        </td>
      </tr>
      {details && (
        <tr className="block border-b border-border bg-muted/40">
          <td
            id={detailsId}
            colSpan={5}
            className="disclosure-enter block space-y-2 px-3 py-3 text-sm [overflow-wrap:anywhere]"
          >
            {details}
          </td>
        </tr>
      )}
    </>
  )
})
