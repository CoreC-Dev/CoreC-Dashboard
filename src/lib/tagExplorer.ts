import type { DataPoint } from '@/types/models'

/** Virtualized row height (px) for the tag table. */
export const ROW_HEIGHT = 48
/** Max samples retained in the live trend chart sliding window. */
export const MAX_TREND_SAMPLES = 100
/** How often the explorer reconciles cached identities with the live stream. */
export const TAG_SNAPSHOT_POLL_MS = 60_000

/** Fixed percentage column widths — header and rows share these so columns
 *  stay aligned inside the virtualized (display:block) table. The device
 *  column (2% each from tag/driver/group/type, total still 100%) exists so
 *  same-name tags on different sub-devices are distinguishable at a glance. */
export const COLS = {
  tag: '18%',
  driver: '10%',
  device: '8%',
  group: '8%',
  value: '14%',
  type: '8%',
  quality: '10%',
  timestamp: '16%',
  actions: '8%',
} as const

/** REST and WS share the same tuple, including names containing delimiters. */
export const tagKey = (p: Pick<DataPoint, 'driver' | 'device' | 'tag'>): string =>
  JSON.stringify([p.driver, p.device ?? '', p.tag])

/** Whether a CoreC data type string represents a numeric (int/uint/float) tag. */
export const isNumericType = (type: string): boolean =>
  type.startsWith('int') || type.startsWith('uint') || type.startsWith('float')

/** Parse an ISO timestamp to whole seconds, falling back to "now" when absent
 *  or unparseable (matches the WS stream's epoch-second time axis). */
export const toSeconds = (ts: string | undefined): number => {
  if (!ts) return Math.floor(Date.now() / 1000)
  const parsed = Date.parse(ts)
  return Number.isNaN(parsed) ? Math.floor(Date.now() / 1000) : Math.floor(parsed / 1000)
}

/** One sampled point on the live trend chart. A sample WITHOUT `value` is a
 * whitespace gap marker: lightweight-charts breaks the line there instead of
 * drawing a fabricated segment across the pause period. */
export interface TrendSample {
  time: number
  value?: number
}

/** A missing or nonnumeric sensor value must not become a zero on the chart. */
export function trendSample(point: DataPoint): TrendSample | undefined {
  const { value, type, timestamp } = point
  if (!isNumericType(type) || typeof value !== 'number' || !Number.isFinite(value)) return
  return { time: toSeconds(timestamp), value }
}

/**
 * Append a value-less gap sample one second after the last real sample.
 * Inserted on trend RESUME so the paused period renders as a blank gap, not a
 * straight line pretending the data was continuous. Pure; no-op on an empty
 * buffer (nothing to break yet).
 */
export const insertPauseGap = (samples: TrendSample[]): TrendSample[] => {
  const last = samples[samples.length - 1]
  if (!last) return samples
  return [...samples, { time: last.time + 1 }]
}

/**
 * Merge freshly staged WS samples into the trend buffer, coalescing
 * same-second updates into ONE sample (last value wins, real timestamp kept).
 * Out-of-order samples (clock skew) are dropped rather than re-dated.
 * Pure; the MAX_TREND_SAMPLES window trim is included.
 */
export const appendTrendSamples = (prev: TrendSample[], staged: TrendSample[]): TrendSample[] => {
  const next = [...prev]
  for (const s of staged) {
    // Resume markers can run ahead of the next reading. Only real samples establish order.
    let end = next.length
    while (end > 0 && next[end - 1].time > s.time && next[end - 1].value === undefined) end--
    const last = next[end - 1]
    if (last && s.time < last.time) continue

    // Keep the gap intact until the reading has passed the ordering check.
    if (end < next.length) next.length = end
    const index = last?.time === s.time ? end - 1 : end
    next[index] = { time: s.time, value: s.value }
  }
  return next.length > MAX_TREND_SAMPLES ? next.slice(next.length - MAX_TREND_SAMPLES) : next
}

/** Quality/staleness filter for the tag explorer's problem-point hunt.
 * Quality codes come straight from DataPoint: 0=Good, 1=Bad, 2=Uncertain. */
export type QualityFilter = 'all' | 'good' | 'bad' | 'uncertain'

export const QUALITY_CODES: Record<Exclude<QualityFilter, 'all'>, number> = {
  good: 0,
  bad: 1,
  uncertain: 2,
}

/** Whether a point survives the quality Select + the "stale tags only" toggle.
 *  Pure so the page memo and the unit tests share the exact same rules. */
export const matchesQualityFilter = (
  point: Pick<DataPoint, 'quality' | 'is_stale'>,
  quality: QualityFilter,
  staleOnly: boolean,
): boolean => {
  if (quality !== 'all' && point.quality !== QUALITY_CODES[quality]) return false
  if (staleOnly && !point.is_stale) return false
  return true
}

/** Past this age a timestamp cell dims. */
export const RELATIVE_DIM_MS = 5 * 60_000

/** Minimal t() surface — keeps this lib free of an i18n instance dependency.
 * Rest-tuple form so an i18next TFunction is assignable (its overloads require
 * the options argument to be present in the tuple when given). */
export type Translate = (
  ...args:
    | [key: string]
    | [key: string, options: { count?: number; defaultValue?: string; [k: string]: unknown }]
) => string

/** Display shape for a monitor timestamp.
 * - <60s old → common.justNow ("刚刚" / "just now")
 * - 1–59min → common.minutesAgo ("3分钟前" / "3m ago")
 * - 1–23h → common.hoursAgo; ≥24h → common.daysAgo
 * - older than RELATIVE_DIM_MS the caller dims the cell, and the full locale
 *   date-time rides along for the hover tooltip.
 * - a MISSING timestamp renders '-' and dims. */
export interface RelativeTimestamp {
  text: string
  /** Full date-time for the title tooltip. */
  full: string
  /** true when older than RELATIVE_DIM_MS (or unknown). */
  dim: boolean
}

export const formatRelativeTime = (ts: string | undefined, t: Translate): RelativeTimestamp => {
  const date = ts ? new Date(ts) : null
  if (!date || Number.isNaN(date.getTime())) return { text: '-', full: '-', dim: true }
  const full = date.toLocaleString()
  const ageMs = Date.now() - date.getTime()
  // Future timestamps (clock skew) count as "just now" — never a negative age.
  if (ageMs < 60_000) return { text: t('common.justNow'), full, dim: false }
  const minutes = Math.floor(ageMs / 60_000)
  const dim = ageMs > RELATIVE_DIM_MS
  if (minutes < 60) return { text: t('common.minutesAgo', { count: minutes }), full, dim }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return { text: t('common.hoursAgo', { count: hours }), full, dim }
  return { text: t('common.daysAgo', { count: Math.floor(hours / 24) }), full, dim }
}
