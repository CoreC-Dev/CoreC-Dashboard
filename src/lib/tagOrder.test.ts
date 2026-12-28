import { describe, expect, it, vi } from 'vitest'
import { tagKey } from '@/lib/tagExplorer'
import {
  emptyTagInventory,
  readingFor,
  reconcileTags,
  type TagInventory,
  updateTags,
} from '@/lib/tagInventory'
import { createTagChoices, createTagOrder, type TagSort } from '@/lib/tagOrder'
import type { DataPoint } from '@/types/models'

function point(i: number, changes: Partial<DataPoint> = {}): DataPoint {
  return {
    driver: `d${i % 4}`,
    device: `m${i % 8}`,
    group: `g${i % 4}`,
    tag: `p-${String(i).padStart(6, '0')}`,
    type: 'float64',
    value: i,
    quality: 0,
    timestamp: new Date(1800000000000 - ((i * 7919) % 30000)).toISOString(),
    ...changes,
  }
}

function patch(tags: TagInventory, points: DataPoint[]) {
  return updateTags(tags, new Map(points.map((pt) => [tagKey(pt), { point: pt, flashTick: 1 }])))
}

const all = {
  selectedDriver: '',
  selectedDevice: null,
  selectedGroup: '',
  selectedQuality: 'all',
  staleOnly: false,
  exactTag: false,
  search: '',
  sort: { key: null, dir: 'asc' },
} as const

function byTime(dir: 'asc' | 'desc') {
  return createTagOrder({ ...all, sort: { key: 'timestamp', dir } })
}

describe('incremental Tag Explorer view', () => {
  it('parses each time once for a 30k sort, only the new time on a move, and none for plain or filtered readings', () => {
    const points = Array.from({ length: 30_000 }, (_, i) => point(i))
    points[0].timestamp = '2030-01-01T00:00:00.123456788Z'
    const original = patch(emptyTagInventory(), points)
    const plain = createTagOrder(all)
    const limited = createTagOrder({ ...all, search: 'P-000000' })
    const choices = createTagChoices([], '')
    const sorted = byTime('desc')
    const updated = point(1, { timestamp: '2030-01-01T00:00:00.123456789Z', value: 123456 })
    const next = patch(original, [updated])
    const parse = vi.spyOn(Date, 'parse')
    try {
      const initial = plain(original)
      const hit = limited(original)
      const options = choices(original)
      expect(hit).toEqual([0])
      expect(initial).toHaveLength(points.length)
      expect(plain(next)).toBe(initial)
      expect(limited(next)).toBe(hit)
      expect(choices(next)).toBe(options)
      expect(parse).not.toHaveBeenCalled()
      const first = sorted(original)
      expect(parse).toHaveBeenCalledTimes(points.length)
      parse.mockClear()
      const moved = sorted(next)
      expect(parse).toHaveBeenCalledTimes(1)
      expect(moved.slice(0, 2)).toEqual([1, 0])
      expect(first[0]).toBe(0)
      expect(moved).toHaveLength(points.length)
      const newer = patch(next, [{ ...updated, timestamp: '2030-01-01T00:00:01Z' }])
      expect(sorted(newer)).toBe(moved)
    } finally {
      parse.mockRestore()
    }
    expect(original.positions).toBe(next.positions)
    expect(original.keys).toBe(next.keys)
    expect(original.readings[0]).toBe(next.readings[0])
    expect(original.readings[1].point).toBe(points[1])
    expect(readingFor(next, tagKey(updated))?.point).toBe(updated)
  })

  it('orders nanoseconds across offsets and breaks only equal instants by insertion order', () => {
    const a = point(1, { timestamp: '2026-01-01T00:00:00.000100001Z' })
    const b = point(2, { timestamp: '2025-12-31T19:00:00.0001-05:00' })
    const c = point(3, { timestamp: '2026-01-01T05:30:00.000100001+05:30' })
    const d = point(4, { timestamp: '2026-01-01T00:00:00.000100000Z' })
    const first = patch(emptyTagInventory(), [a, b, c, d])
    const asc = byTime('asc')
    const desc = byTime('desc')
    const ascending = asc(first)
    const descending = desc(first)
    expect(ascending).toEqual([1, 3, 0, 2])
    expect(descending).toEqual([0, 2, 1, 3])
    const same = patch(first, [{ ...a, timestamp: c.timestamp }])
    expect(asc(same)).toBe(ascending)
    expect(desc(same)).toBe(descending)
    const next = patch(same, [
      { ...a, timestamp: '2026-01-01T00:00:00.000099999Z' },
      { ...b, timestamp: '2026-01-01T00:00:00.000100002Z' },
      { ...c, timestamp: b.timestamp },
    ])
    expect(asc(next)).toEqual([0, 2, 3, 1])
    expect(desc(next)).toEqual([1, 2, 3, 0])
  })

  it('normalizes short fractions and separates instants on either side of the epoch', () => {
    const stamps = [
      '1970-01-01T00:00:00.1Z',
      '1969-12-31T23:59:59.999999999Z',
      '1970-01-01T00:00:00Z',
      '1969-12-31T20:30:00.10-03:30',
      '1970-01-01T00:00:00.099999999Z',
      '1970-01-01T01:00:00.000000001+01:00',
    ]
    const tags = patch(
      emptyTagInventory(),
      stamps.map((timestamp, i) => point(i, { timestamp })),
    )
    expect(byTime('asc')(tags)).toEqual([1, 2, 5, 4, 0, 3])
    expect(byTime('desc')(tags)).toEqual([0, 3, 4, 5, 2, 1])
  })

  it('updates hidden rows and driver-scoped options, including empty device and a literal all driver', () => {
    const a = point(0, { driver: 'all', device: undefined, tag: 'Temp' })
    const b = { ...a, device: 'line/a', group: 'hidden', quality: 1, is_stale: true }
    const other = { ...b, driver: 'other', group: 'unrelated' }
    const tags = patch(emptyTagInventory(), [a, b, other])
    const choices = createTagChoices([], 'all')
    const order = createTagOrder({
      ...all,
      selectedDriver: 'all',
      selectedDevice: '',
      selectedQuality: 'bad',
      staleOnly: true,
      search: 'Temp',
      exactTag: true,
    })
    expect(order(tags)).toEqual([])
    expect(choices(tags)).toEqual({
      drivers: ['all', 'other'],
      devices: ['', 'line/a'],
      uniqueGroups: ['g0', 'hidden'],
    })
    const next = patch(tags, [
      { ...a, device: '', value: 11, group: 'new', quality: 1, is_stale: true },
      { ...b, value: 222 },
    ])
    expect(order(next)).toEqual([0])
    expect(choices(next).uniqueGroups).toEqual(['hidden', 'new'])
    expect(createTagOrder({ ...all, search: 'hidden' })(next)).toEqual([1])
    expect(createTagOrder({ ...all, search: 'temp', exactTag: true })(next)).toEqual([])
    expect(readingFor(next, tagKey(b))?.point.value).toBe(222)
    const unstale = patch(next, [{ ...a, quality: 1, is_stale: false }])
    expect(order(unstale)).toEqual([])
  })

  it('matches full filtering and stable sorting through batch moves, skipped versions, pruning and reinsertion', () => {
    const queries = ([null, 'tag', 'timestamp'] as const).flatMap((key) =>
      (['asc', 'desc'] as const).map((dir) => {
        const sort: TagSort = { key, dir }
        return { sort, select: createTagOrder({ ...all, selectedQuality: 'good', sort }) }
      }),
    )
    const pts = Array.from({ length: 90 }, (_, i) =>
      point(i, { tag: `t${i % 5}`, device: `dev${i}` }),
    )
    const instants = [
      '2027-01-15T08:00:00.12345679Z',
      '2027-01-15T03:00:00.123456789-05:00',
      '2027-01-15T09:00:00.123456790+01:00',
      '2027-01-15T08:00:00.123456791Z',
    ]
    const nanos = (timestamp: string) => Number(timestamp.match(/\.(\d+)/)?.[1].padEnd(9, '0'))
    let tags = patch(emptyTagInventory(), pts)
    function check() {
      for (const { sort, select } of queries) {
        const expected = tags.readings.map(({ point }) => point).filter((p) => p.quality === 0)
        if (sort.key)
          expected.sort(
            (a, b) =>
              (sort.dir === 'asc' ? 1 : -1) *
              (sort.key === 'tag'
                ? a.tag.localeCompare(b.tag)
                : Date.parse(a.timestamp) - Date.parse(b.timestamp) ||
                  nanos(a.timestamp) - nanos(b.timestamp)),
          )
        const order = select(tags)
        expect(order).toEqual(createTagOrder({ ...all, selectedQuality: 'good', sort })(tags))
        const actual = order.map((index) => tags.readings[index].point)
        expect(actual.length).toBe(expected.length)
        expect(actual.every((p, i) => p === expected[i])).toBe(true)
      }
    }
    check()
    for (let round = 0; round < 30; round++) {
      tags = patch(
        tags,
        Array.from({ length: round === 7 ? 80 : 8 }, (_, j) => ({
          ...pts[(round * 7 + j * 13) % pts.length],
          quality: (round + j) % 3 === 0 ? 1 : 0,
          timestamp: instants[(round + j) % instants.length],
        })),
      )
      if (round % 5 !== 0) check()
    }
    const keep = pts.slice(3)
    const snapshot = { complete: true, scope: { driver: '' }, startedAt: 1, points: keep }
    tags = reconcileTags(tags, snapshot, new Map()).tags
    expect(tags.keys).toEqual(keep.map(tagKey))
    check()
    tags = patch(tags, pts.slice(0, 3))
    expect(tags.keys).toEqual([...keep, ...pts.slice(0, 3)].map(tagKey))
    check()
  })
})
