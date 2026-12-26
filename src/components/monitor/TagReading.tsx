import { useTranslation } from 'react-i18next'
import { QualityLabel } from '@/lib/constants'
import { formatRelativeTime } from '@/lib/tagExplorer'
import type { DataPoint } from '@/types/models'

export function TagValue({ point }: { point: DataPoint }) {
  const { t } = useTranslation()
  const { value, type } = point
  const unit = point.metadata?.unit
  const unsafe =
    (type === 'int64' || type === 'uint64') &&
    typeof value === 'number' &&
    !Number.isSafeInteger(value)
  const text =
    value == null || (typeof value === 'number' && !Number.isFinite(value))
      ? t('tags.noReading')
      : typeof value === 'boolean'
        ? t(value ? 'tags.trueValue' : 'tags.falseValue')
        : typeof value === 'string' || typeof value === 'object'
          ? JSON.stringify(value)
          : String(value)

  return (
    <span className="whitespace-pre-wrap font-mono font-semibold tabular-nums [overflow-wrap:anywhere]">
      <bdi>{text}</bdi>
      {unit && (
        <>
          {' '}
          <bdi className="font-normal">{unit}</bdi>
        </>
      )}
      {unsafe && (
        <span className="block text-xs text-status-warning">{t('tags.precisionLost')}</span>
      )}
    </span>
  )
}

export function TagQuality({ point }: { point: DataPoint }) {
  const { t } = useTranslation()
  const quality = QualityLabel[point.quality]
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1 [overflow-wrap:anywhere]">
      <span className={`rounded-md border px-1.5 py-0.5 text-xs ${quality?.color ?? ''}`}>
        {quality ? t(quality.key) : t('common.unknown')}
      </span>
      {point.is_stale && (
        <span className="font-semibold text-status-warning">{t('tags.stale')}</span>
      )}
    </span>
  )
}

export function TagTimestamp({ timestamp, now }: { timestamp: string; now?: number }) {
  const { t } = useTranslation()
  const time = Date.parse(timestamp)
  if (!Number.isFinite(time) || timestamp.startsWith('0001-'))
    return <span>{t('common.unknown')}</span>
  const ts = formatRelativeTime(timestamp, t)
  return (
    <time dateTime={timestamp} className="tabular-nums [overflow-wrap:anywhere]">
      {ts.full}
      {now !== undefined && (
        <span title={ts.full} className={`block text-xs ${ts.dim ? 'text-muted-foreground' : ''}`}>
          {time > Date.now() + 1000 ? t('tags.futureTime') : ts.text}
        </span>
      )}
    </time>
  )
}
