/** Epoch nanoseconds exceed Number's safe range. Keep the sub-millisecond part separate. */
export interface TagTime {
  millis: number
  nanos: number
}

export function parseTagTime(timestamp: string): TagTime {
  const dot = timestamp.indexOf('.')
  if (dot !== -1) {
    // RFC3339Nano ends in Z or ±HH:MM. Date.parse only guarantees three fractional digits.
    const zone = timestamp.length - (timestamp.endsWith('Z') ? 1 : 6)
    const endMillis = dot + 4
    if (zone !== endMillis) {
      const whole = timestamp.slice(0, Math.min(zone, endMillis)).padEnd(endMillis, '0')
      return {
        millis: Date.parse(whole + timestamp.slice(zone)),
        nanos: Number(timestamp.slice(endMillis, Math.min(zone, dot + 10)).padEnd(6, '0')),
      }
    }
  }
  return { millis: Date.parse(timestamp), nanos: 0 }
}

export function compareTagTimes(a: TagTime, b: TagTime) {
  return a.millis === b.millis ? a.nanos - b.nanos : a.millis - b.millis
}

export function compareTagTimestamps(a: string, b: string) {
  return a === b ? 0 : compareTagTimes(parseTagTime(a), parseTagTime(b))
}
