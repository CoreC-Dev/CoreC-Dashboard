export interface MetricEntry {
  name: string
  labels: Record<string, string>
  value: number
}

export function parsePrometheusMetrics(raw: string): MetricEntry[] {
  const lines = raw.split('\n')
  const results: MetricEntry[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    // metric_name{label="val",...} 123.45
    // or metric_name 123.45
    // The label section is delimited by the opening brace and the matching
    // closing brace. A naive [^}]* would truncate at the first '}' inside a
    // label value (e.g. my_metric{label="val_}"} 1). We scan for the real
    // closing brace by respecting quoted strings: a '}' inside quotes does
    // not terminate the label block.
    const nameMatch = trimmed.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)/)
    if (!nameMatch) continue
    const name = nameMatch[1]
    let rest = trimmed.slice(nameMatch[0].length)

    let rawLabels: string | undefined
    if (rest.startsWith('{')) {
      // Find the closing brace that is NOT inside a quoted string.
      let inString = false
      let closeIdx = -1
      for (let i = 1; i < rest.length; i++) {
        const ch = rest[i]
        if (inString && ch === '\\') i++
        else if (ch === '"') inString = !inString
        else if (ch === '}' && !inString) {
          closeIdx = i
          break
        }
      }
      if (closeIdx === -1) continue // malformed — no closing brace
      rawLabels = rest.slice(1, closeIdx)
      rest = rest.slice(closeIdx + 1)
    }

    const valueMatch = rest.match(/^\s+([^\s]+)/)
    if (!valueMatch) continue
    const val = Number(valueMatch[1])
    if (!Number.isFinite(val)) continue

    const labels: Record<string, string> = Object.create(null)
    if (rawLabels) {
      const labelRegex = /\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"((?:[^"\\]|\\["\\n])*)"\s*(?:,\s*|$)/y
      let offset = 0
      while (offset < rawLabels.length) {
        const m = labelRegex.exec(rawLabels)
        if (!m || Object.hasOwn(labels, m[1])) break
        labels[m[1]] = m[2].replace(/\\(.)/g, (_, ch) => (ch === 'n' ? '\n' : ch))
        offset = labelRegex.lastIndex
      }
      if (offset !== rawLabels.length) continue
    }

    results.push({ name, labels, value: val })
  }

  return results
}

/**
 * A single cumulative bucket from a Prometheus histogram.
 *
 * `le` is the upper bound (the `le="..."` label value). The final
 * overflow bucket is exposed by Prometheus as `le="+Inf"` and decoded
 * here as `le: Infinity`. `count` is the cumulative number of
 * observations with value ≤ le.
 */
export interface HistogramBucket {
  le: number
  count: number
}

interface Distribution {
  buckets: HistogramBucket[]
  count: number | null
  sum: number | null
}

export interface HistogramSeries extends Distribution {
  labels: Record<string, string>
}

/** Family totals and the individual distributions that contributed to them. */
export interface Histogram extends Distribution {
  name: string
  series: HistogramSeries[]
}

function total(series: HistogramSeries[], key: 'count' | 'sum') {
  let result = 0
  for (const row of series) {
    const value = row[key]
    if (value === null) return null
    result += value
  }
  return Number.isFinite(result) ? result : null
}

/** Only boundaries present in every distribution have a meaningful cumulative total. */
function mergeBuckets(series: HistogramSeries[]): HistogramBucket[] {
  const totals = new Map<number, number>()
  for (const [i, row] of series.entries()) {
    const shared = new Set<number>()
    for (const { le, count } of row.buckets) {
      if (i > 0 && !totals.has(le)) continue
      totals.set(le, (totals.get(le) ?? 0) + count)
      shared.add(le)
    }
    for (const le of totals.keys()) if (!shared.has(le)) totals.delete(le)
  }
  return Array.from(totals, ([le, count]) => ({ le, count }))
}

/** Join companions on the full label set before aggregating by metric name. */
export function extractHistograms(metrics: MetricEntry[]): Map<string, Histogram> {
  const families = new Map<string, Map<string, HistogramSeries>>()
  for (const { name, labels, value } of metrics) {
    const match = /^(.+)_(bucket|count|sum)$/.exec(name)
    if (!match) continue
    const [, base, kind] = match
    const { le, ...dimensions } = labels
    const bound = le === '+Inf' || le === 'Inf' ? Infinity : Number(le)
    if (kind === 'bucket' && (!le?.trim() || Number.isNaN(bound))) continue
    const identity = kind === 'bucket' ? dimensions : labels
    const keys = Object.keys(identity).sort()
    const key = JSON.stringify(keys.map((k) => [k, identity[k]]))
    let family = families.get(base)
    if (!family) {
      family = new Map()
      families.set(base, family)
    }
    let row = family.get(key)
    if (!row) {
      row = { labels: identity, count: null, sum: null, buckets: [] }
      family.set(key, row)
    }
    if (kind === 'bucket') row.buckets.push({ le: bound, count: value })
    else if (kind === 'count' || kind === 'sum') {
      // Duplicate companions have no unambiguous value.
      row[kind] = row[kind] === null ? value : Number.NaN
    }
  }

  const histograms = new Map<string, Histogram>()
  for (const [name, family] of families) {
    // Stable order also makes floating-point sums independent of scrape order.
    const series = [...family.keys()].sort().map((key) => family.get(key)!)
    for (const row of series) {
      row.buckets.sort((a, b) => a.le - b.le)
      const last = row.buckets.at(-1)
      if (last?.le === Infinity) row.count ??= last.count
      if (row.count !== null && (!Number.isSafeInteger(row.count) || row.count < 0))
        row.count = null
      if (!Number.isFinite(row.sum)) row.sum = null
      if (
        (last?.le === Infinity && row.count !== last.count) ||
        row.buckets.some(
          ({ le, count }, i, buckets) =>
            !Number.isSafeInteger(count) ||
            count < 0 ||
            (row.count !== null && count > row.count) ||
            (i > 0 && (buckets[i - 1].le === le || buckets[i - 1].count > count)),
        )
      )
        row.buckets = []
    }
    histograms.set(name, {
      name,
      series,
      count: total(series, 'count'),
      sum: total(series, 'sum'),
      buckets: mergeBuckets(series),
    })
  }
  return histograms
}

/**
 * Estimate a quantile (0–1) from a Prometheus histogram using linear
 * interpolation between bucket boundaries. `buckets` must be sorted by
 * `le` ascending (as {@link extractHistograms} returns). `count` is the
 * total observation count; when `null`, the largest bucket count is
 * used as the total.
 *
 * Returns `null` when the distribution cannot be estimated (no buckets
 * or zero observations). When the target rank falls inside the `+Inf`
 * overflow bucket, the last finite bucket boundary is returned as a
 * conservative estimate (one cannot interpolate toward infinity).
 */
export function estimateQuantile(
  buckets: HistogramBucket[],
  count: number | null,
  quantile: number,
): number | null {
  if (buckets.length === 0 || !Number.isFinite(buckets[0].le)) return null

  const total = count !== null ? count : buckets[buckets.length - 1].count
  if (total <= 0) return null
  if (quantile <= 0) return 0
  if (quantile >= 1) {
    const lastFinite = lastFiniteBoundary(buckets)
    return lastFinite !== null ? lastFinite : null
  }

  const target = quantile * total
  let prevCount = 0
  let prevLe = 0
  for (const bucket of buckets) {
    if (bucket.count >= target) {
      if (Number.isFinite(bucket.le)) {
        const span = bucket.count - prevCount
        if (span <= 0) return prevLe
        const fraction = (target - prevCount) / span
        return prevLe + fraction * (bucket.le - prevLe)
      }
      // Target falls in the +Inf overflow bucket — anchor on the last
      // finite boundary (cannot interpolate toward infinity).
      return prevLe
    }
    prevCount = bucket.count
    if (Number.isFinite(bucket.le)) prevLe = bucket.le
  }

  // target exceeds every bucket count — return the last finite boundary.
  return lastFiniteBoundary(buckets)
}

/** Upper bound of the last finite bucket, or null if none are finite. */
function lastFiniteBoundary(buckets: HistogramBucket[]): number | null {
  for (let i = buckets.length - 1; i >= 0; i--) {
    if (Number.isFinite(buckets[i].le)) return buckets[i].le
  }
  return null
}
