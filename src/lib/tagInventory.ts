import { TAG_SNAPSHOT_POLL_MS, tagKey } from '@/lib/tagExplorer'
import { compareTagTimestamps } from '@/lib/tagTime'
import type { DataPoint } from '@/types/models'
import type { TagSnapshot } from '@/types/tagSnapshot'

export interface TagReading {
  point: DataPoint
  flashTick: number
}

export interface TagInventory {
  /** Insertion order also breaks ties in both directions of a stable sort. */
  keys: readonly string[]
  positions: ReadonlyMap<string, number>
  readings: readonly TagReading[]
  /** Invalidated only by changes to identity or group. */
  choicesVersion: symbol
  /** One batch only; a skipped render must derive its view from the full inventory. */
  version: symbol
  delta?: { from: symbol; changed: readonly number[] }
}

export function emptyTagInventory(): TagInventory {
  return {
    keys: [],
    positions: new Map(),
    readings: [],
    choicesVersion: Symbol(),
    version: Symbol(),
  }
}

export function readingFor(tags: TagInventory, key: string) {
  const index = tags.positions.get(key)
  return index === undefined ? undefined : tags.readings[index]
}

/** Publish one immutable batch. Only membership changes need a new tuple index. */
export function updateTags(
  tags: TagInventory,
  updates: ReadonlyMap<string, TagReading>,
  removed?: ReadonlySet<string>,
): TagInventory {
  if (!updates.size && !removed?.size) return tags
  const compact = !!removed?.size
  const readings: TagReading[] = compact ? [] : tags.readings.slice()
  let positions: Map<string, number> | undefined
  let keys: string[] | undefined
  if (compact) {
    positions = new Map()
    keys = []
    for (const [key, index] of tags.positions) {
      if (removed.has(key)) continue
      positions.set(key, readings.length)
      keys.push(key)
      readings.push(tags.readings[index])
    }
  }
  let choicesChanged = compact
  const changed: number[] = []
  for (const [key, reading] of updates) {
    let index = (positions ?? tags.positions).get(key)
    if (index === undefined) {
      positions ??= new Map(tags.positions)
      keys ??= tags.keys.slice()
      index = readings.length
      positions.set(key, index)
      keys.push(key)
      choicesChanged = true
    } else if (readings[index].point.group !== reading.point.group) {
      choicesChanged = true
    }
    readings[index] = reading
    changed.push(index)
  }
  return {
    readings,
    positions: positions ?? tags.positions,
    keys: keys ?? tags.keys,
    choicesVersion: choicesChanged ? Symbol() : tags.choicesVersion,
    version: Symbol(),
    delta: compact || !tags.keys.length ? undefined : { from: tags.version, changed },
  }
}

/** Only removed keys and their last timestamps survive, in monotonic expiry order. */
export function createTagWatermarks(capacity = 32_768, ttlMs = 2 * TAG_SNAPSHOT_POLL_MS) {
  const marks = new Map<string, { timestamp: string; expiresAt: number }>()

  function record(tags: TagInventory, removed: ReadonlySet<string>, now: number) {
    for (const [key, mark] of marks) {
      if (mark.expiresAt > now && marks.size + removed.size <= capacity) break
      marks.delete(key)
    }
    let skip = removed.size - capacity
    for (const key of removed) {
      if (skip-- > 0) continue
      const reading = readingFor(tags, key)
      if (reading) marks.set(key, { timestamp: reading.point.timestamp, expiresAt: now + ttlMs })
    }
  }

  function accept(key: string, timestamp: string, now: number, authoritative = false) {
    const mark = marks.get(key)
    if (!mark) return true
    if (
      !authoritative &&
      now < mark.expiresAt &&
      compareTagTimestamps(timestamp, mark.timestamp) <= 0
    ) {
      return false
    }
    marks.delete(key)
    return true
  }

  return { record, accept }
}

/** The live batch has already been drained, including points still waiting for a frame. */
export function reconcileTags(
  tags: TagInventory,
  snapshot: TagSnapshot,
  streamTimes: ReadonlyMap<string, number>,
  watermarks?: ReturnType<typeof createTagWatermarks>,
) {
  const now = performance.now()
  const seen = new Set<string>()
  const updates = new Map<string, TagReading>()
  const removed = new Set<string>()
  let discovered = 0
  const updatedDuringFetch = (key: string) => (streamTimes.get(key) ?? -1) >= snapshot.startedAt
  for (const point of snapshot.points) {
    const key = tagKey(point)
    seen.add(key)
    const live = readingFor(tags, key)
    if (!live) {
      if (watermarks && !watermarks.accept(key, point.timestamp, now, snapshot.complete)) continue
      updates.set(key, { point, flashTick: 0 })
      discovered++
    } else if (!updatedDuringFetch(key)) {
      const comparison = compareTagTimestamps(point.timestamp, live.point.timestamp)
      if (comparison === 0) {
        if (point.is_stale !== live.point.is_stale) {
          updates.set(key, { ...live, point: { ...live.point, is_stale: point.is_stale } })
        }
      } else if (comparison > 0) {
        updates.set(key, { point, flashTick: live.flashTick })
      }
    }
  }
  if (snapshot.complete) {
    const driver = snapshot.scope.driver
    for (const [key, index] of tags.positions) {
      if (driver && tags.readings[index].point.driver !== driver) continue
      if (!seen.has(key) && !updatedDuringFetch(key)) removed.add(key)
    }
  }
  watermarks?.record(tags, removed, now)
  return { tags: updateTags(tags, updates, removed), discovered, removed }
}
