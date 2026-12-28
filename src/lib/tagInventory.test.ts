import { describe, expect, it } from 'vitest'
import { tagKey } from '@/lib/tagExplorer'
import {
  createTagWatermarks,
  emptyTagInventory,
  reconcileTags,
  updateTags,
} from '@/lib/tagInventory'
import type { DataPoint } from '@/types/models'

const reading: DataPoint = {
  driver: 'pump',
  tag: 'temperature',
  type: 'float64',
  value: 21,
  quality: 0,
  timestamp: '2026-01-01T00:00:00.123456789Z',
}

function inventory(...points: DataPoint[]) {
  return updateTags(
    emptyTagInventory(),
    new Map(points.map((point) => [tagKey(point), { point, flashTick: 3 }])),
  )
}

describe('snapshot instants', () => {
  const snapshot = { complete: true, scope: { driver: '' }, startedAt: 10 }
  const live = inventory(reading)
  const newer = { ...reading, value: 30, timestamp: '2025-12-31T19:00:00.12345679-05:00' }

  it('applies a one-nanosecond advance but preserves the live payload on an equal instant', () => {
    const update = { ...snapshot, points: [newer] }
    const { tags } = reconcileTags(live, update, new Map())
    expect(tags.readings).toEqual([{ point: newer, flashTick: 3 }])
    const older = { ...snapshot, points: [{ ...reading, is_stale: true }] }
    expect(reconcileTags(tags, older, new Map()).tags).toBe(tags)
    const equal = { ...reading, timestamp: '2026-01-01T05:30:00.123456790+05:30' }
    expect(reconcileTags(tags, { ...snapshot, points: [equal] }, new Map()).tags).toBe(tags)
    const stale = { ...snapshot, points: [{ ...equal, is_stale: true }] }
    expect(reconcileTags(tags, stale, new Map()).tags.readings).toEqual([
      { point: { ...newer, is_stale: true }, flashTick: 3 },
    ])
  })

  it('keeps a frame received during fetch even if the returned instant is newer', () => {
    const arrivals = new Map([[tagKey(reading), snapshot.startedAt]])
    expect(reconcileTags(live, { ...snapshot, points: [newer] }, arrivals).tags).toBe(live)
  })
})

describe('removed tag watermarks', () => {
  const tags = inventory(...['a', 'b', 'c'].map((device) => ({ ...reading, device })))
  const [a, b, c] = tags.keys

  it('bounds an oversized removal batch and evicts oldest first across batches', () => {
    const marks = createTagWatermarks(2, 100)
    marks.record(tags, new Set([a, b, c]), 0)
    expect(marks.accept(a, reading.timestamp, 1)).toBe(true)
    expect(marks.accept(b, reading.timestamp, 1)).toBe(false)
    marks.record(tags, new Set([a]), 2)
    expect(marks.accept(b, reading.timestamp, 3)).toBe(true)
    expect(marks.accept(c, reading.timestamp, 3)).toBe(false)
    expect(marks.accept(a, reading.timestamp, 3)).toBe(false)
  })

  it('expires each key from removal time, not from a replay or subsequent snapshot', () => {
    const marks = createTagWatermarks(2, 100)
    marks.record(tags, new Set([a]), 10)
    marks.record(tags, new Set([b]), 20)
    expect(marks.accept(a, reading.timestamp, 109)).toBe(false)
    expect(marks.accept(a, reading.timestamp, 110)).toBe(true)
    expect(marks.accept(b, reading.timestamp, 110)).toBe(false)
    marks.record(tags, new Set(), 120)
    expect(marks.accept(b, reading.timestamp, 120)).toBe(true)
  })
})
