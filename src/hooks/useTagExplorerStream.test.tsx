// @vitest-environment jsdom
// useTagExplorerStream — on trend RESUME after a pause, a
// value-less gap sample must be appended after the last real sample so the
// chart breaks the line across the paused period; on the live path,
// same-second WS updates must coalesce into one sample instead of being
// re-dated +1s. The WebSocket class is stubbed with its constructor args
// recorded; the hook's real state machinery (rAF batching, refs, seeding)
// runs for real.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTagExplorerStream } from '@/hooks/useTagExplorerStream'
import { tagKey } from '@/lib/tagExplorer'
import { readingFor } from '@/lib/tagInventory'
import type { DataPoint } from '@/types/models'
import type { TagSnapshot } from '@/types/tagSnapshot'

const socketArgs: unknown[][] = []
vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    constructor(...args: unknown[]) {
      socketArgs.push(args)
    }
    destroy = vi.fn()
  },
}))

const TREND_POINT: DataPoint = {
  driver: 'plc1',
  device: 'meter-01',
  tag: 'temperature',
  value: 0,
  type: 'float32',
  quality: 0,
  timestamp: '2026-01-01T12:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  socketArgs.length = 0
})

afterEach(() => {
  cleanup()
})

function renderStream() {
  return renderHook(() => useTagExplorerStream({ snapshot: undefined, selectedDriver: 'all' }))
}

describe('useTagExplorerStream — pause gap on resume', () => {
  it('stages a value-less gap sample one second after the last real sample on resume', () => {
    const { result } = renderStream()

    act(() => {
      result.current.setTrendSamples([
        { time: 100, value: 5 },
        { time: 103, value: 6 },
      ])
    })
    act(() => {
      result.current.setTrendPaused(true)
    })
    // Pausing alone must NOT alter the buffer.
    expect(result.current.trendSamples).toEqual([
      { time: 100, value: 5 },
      { time: 103, value: 6 },
    ])

    act(() => {
      result.current.setTrendPaused(false)
    })

    expect(result.current.trendSamples).toEqual([
      { time: 100, value: 5 },
      { time: 103, value: 6 },
      { time: 104 }, // whitespace gap: no value
    ])
  })

  it('inserts no gap when resuming with an empty trend buffer', () => {
    const { result } = renderStream()

    act(() => {
      result.current.setTrendPaused(true)
    })
    act(() => {
      result.current.setTrendPaused(false)
    })

    expect(result.current.trendSamples).toEqual([])
  })

  it('each pause→resume cycle adds exactly one gap marker', () => {
    const { result } = renderStream()

    act(() => {
      result.current.setTrendSamples([{ time: 10, value: 1 }])
    })
    // Two full pause→resume cycles → two gap markers, each appended after
    // the then-last sample.
    for (const paused of [true, false, true, false]) {
      act(() => {
        result.current.setTrendPaused(paused)
      })
    }

    expect(result.current.trendSamples).toEqual([
      { time: 10, value: 1 },
      { time: 11 },
      { time: 12 },
    ])
  })
})

describe('useTagExplorerStream — same-second coalescing', () => {
  it('merges same-second WS samples into one point instead of re-dating them +1s', async () => {
    const { result } = renderStream()

    act(() => {
      result.current.setTrendTag(TREND_POINT)
    })
    // The socket's onMessage is the 3rd constructor argument.
    const onMessage = socketArgs[0]?.[2] as (p: DataPoint) => void
    const sec = (ms: number) => new Date(Date.parse('2026-01-01T12:00:00Z') + ms).toISOString()
    act(() => {
      // Three updates inside the SAME second, then one in the next.
      onMessage({ ...TREND_POINT, value: 1, timestamp: sec(100) })
      onMessage({ ...TREND_POINT, value: 2, timestamp: sec(400) })
      onMessage({ ...TREND_POINT, value: 3, timestamp: sec(700) })
      onMessage({ ...TREND_POINT, value: 4, timestamp: sec(1_000) })
    })

    // The rAF flush lands asynchronously in jsdom — poll for it.
    await vi.waitFor(() => {
      expect(result.current.trendSamples.length).toBeGreaterThan(0)
    })
    const base = Math.floor(Date.parse('2026-01-01T12:00:00Z') / 1000)
    expect(result.current.trendSamples).toEqual([
      { time: base, value: 3 }, // coalesced: last value at the REAL second
      { time: base + 1, value: 4 }, // no fabricated +1s drift between them
    ])
  })
})

describe('useTagExplorerStream — snapshot reconcile', () => {
  const pt = (tag: string, value: number): DataPoint => ({
    driver: 'plc1',
    device: '',
    tag,
    value,
    type: 'int32',
    quality: 0,
    timestamp: '2026-01-01T12:00:00Z',
  })

  const snapshot = (...points: DataPoint[]): TagSnapshot => ({
    points,
    scope: { driver: '' },
    complete: true,
    startedAt: performance.now(),
  })

  function renderReconcile(onTagsDiscovered = vi.fn()) {
    return renderHook(
      (data: TagSnapshot | undefined) =>
        useTagExplorerStream({ snapshot: data, selectedDriver: 'all', onTagsDiscovered }),
      { initialProps: undefined as TagSnapshot | undefined },
    )
  }

  it('seeds the FIRST snapshot without a discovery notice', () => {
    const onTagsDiscovered = vi.fn()
    const { result, rerender } = renderReconcile(onTagsDiscovered)
    rerender(snapshot(pt('a', 1), pt('b', 2)))
    expect(result.current.tags.keys).toHaveLength(2)
    expect(onTagsDiscovered).not.toHaveBeenCalled()
  })

  it('adds and removes points once even when a snapshot is rendered twice', () => {
    const discovered = vi.fn()
    const { result, rerender } = renderReconcile(discovered)
    rerender(snapshot(pt('a', 1), pt('b', 2)))
    const second = snapshot(pt('b', 2), pt('c', 3))
    rerender(second)
    rerender(second)
    expect(result.current.tags.readings.map(({ point }) => point)).toEqual(second.points)
    expect(discovered).toHaveBeenCalledExactlyOnceWith(1)
  })

  it('keeps every driver/device identity and only prunes inside a complete scope', () => {
    const { result, rerender } = renderReconcile()
    const a = pt('temp', 1)
    const b = { ...a, driver: 'plc2' }
    const c = { ...b, device: 'meter' }
    rerender(snapshot(a, b, c))
    rerender({ ...snapshot(a), complete: false })
    expect(result.current.tags.readings.map(({ point }) => point)).toEqual([a, b, c])
    rerender({ ...snapshot(c), scope: { driver: 'plc2' } })
    expect(result.current.tags.readings.map(({ point }) => point)).toEqual([a, c])
    rerender(snapshot())
    expect(result.current.tags.keys).toEqual([])
  })

  it('protects staged WS updates during fetch but allows the next snapshot to remove them', async () => {
    const { result, rerender } = renderReconcile()
    const a = pt('temp', 1)
    const b = { ...a, driver: 'plc2' }
    const send = socketArgs[0][2] as (p: unknown) => void
    const fetching = { ...snapshot(a), startedAt: 0 }
    act(() => {
      send({ ...a, value: 42 })
      send(b)
      send({ ...b, tag: 'bad', quality: -1 })
    })
    rerender(fetching)
    expect(readingFor(result.current.tags, tagKey(a))?.point.value).toBe(42)
    expect(readingFor(result.current.tags, tagKey(b))?.point).toEqual(b)
    expect(result.current.tags.keys).toHaveLength(2)
    rerender({ ...snapshot(), startedAt: performance.now() + 1 })
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(result.current.tags.readings).toEqual([])
    expect(result.current.tags.positions.size).toBe(0)
  })

  it('ignores late and off-scope frames, retaining the newest reading across a subscription change', async () => {
    const { result, rerender } = renderHook(
      (driver: string) => useTagExplorerStream({ snapshot: undefined, selectedDriver: driver }),
      { initialProps: 'plc1' },
    )
    const first = socketArgs[0][2] as (point: DataPoint) => void
    act(() => first({ ...TREND_POINT, driver: 'plc2' }))
    expect(result.current.stream.lastFrameAt).toBeNull()
    act(() => {
      first({ ...TREND_POINT, value: 222, timestamp: '2026-01-01T12:00:02Z' })
      first(TREND_POINT)
    })
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    const latest = () => readingFor(result.current.tags, tagKey(TREND_POINT))
    expect(latest()?.point.value).toBe(222)
    expect(latest()?.flashTick).toBe(1)
    rerender('plc2')
    act(() => first({ ...TREND_POINT, value: 111, timestamp: '2026-01-01T12:00:03Z' }))
    expect(result.current.stream.lastFrameAt).toBeNull()
    expect(latest()?.point.value).toBe(222)
  })

  it('compares queued and flushed frames to the nanosecond, accepting equal-instant updates', async () => {
    const { result, rerender } = renderReconcile()
    const send = socketArgs[0][2] as (point: DataPoint) => void
    const first = { ...pt('temp', 1), timestamp: '2026-01-01T12:00:00.123456789Z' }
    const fresh = { ...first, value: 2, timestamp: '2026-01-01T07:00:00.12345679-05:00' }
    const equal = { ...first, value: 3, timestamp: '2026-01-01T17:30:00.123456790+05:30' }
    rerender(snapshot(first))
    act(() => {
      result.current.setTrendTag(first)
      send(fresh)
      send(first)
      send(equal)
      send(first)
    })
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    const live = result.current.tags
    expect(live.readings).toEqual([{ point: equal, flashTick: 2 }])
    expect(result.current.trendSamples).toEqual([
      { time: Math.floor(Date.parse(first.timestamp) / 1000), value: 3 },
    ])
    act(() => send(first))
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(result.current.tags).toBe(live)
    expect(result.current.trendSamples[0].value).toBe(3)
  })

  it('guards the last staged instant through driver changes and reconnects until a newer frame', async () => {
    const onReconnect = vi.fn()
    const seed = pt('temp', 1)
    const other = { ...seed, driver: 'plc2' }
    const latest = { ...seed, value: 2, timestamp: '2026-01-01T12:00:00.000000002Z' }
    const newer = { ...seed, value: 3, timestamp: '2026-01-01T12:00:00.000000003Z' }
    const { result, rerender } = renderHook(
      ({ data, driver }) =>
        useTagExplorerStream({ snapshot: data, selectedDriver: driver, onReconnect }),
      { initialProps: { data: snapshot(seed, other), driver: 'all' } },
    )
    const initial = socketArgs[0][2] as (point: DataPoint) => void
    act(() => initial(latest))
    const removed = { ...snapshot(), scope: { driver: 'plc1' }, startedAt: performance.now() + 1 }
    rerender({ data: removed, driver: 'plc1' })
    expect(result.current.tags.keys).toEqual([tagKey(other)])
    const send = socketArgs[1][2] as (point: DataPoint) => void
    const status = socketArgs[1][3] as (state: string) => void
    act(() => {
      result.current.setTrendTag(seed)
      status('closed')
      status('connecting')
      status('open')
      initial(newer)
      send({ ...newer, driver: 'plc2' })
      send({ ...seed, timestamp: '2026-01-01T12:00:00.000000001Z' })
      send({ ...seed, timestamp: '2026-01-01T13:00:00.000000002+01:00' })
    })
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(onReconnect).toHaveBeenCalledTimes(1)
    expect(result.current.stream.receivedSinceOpen).toBe(false)
    expect(result.current.tags.readings).toEqual([{ point: other, flashTick: 0 }])
    expect(result.current.trendSamples).toEqual([])
    act(() => {
      send(newer)
      send(latest)
      send({ ...seed, device: 'another' })
    })
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(result.current.stream.receivedSinceOpen).toBe(true)
    expect(result.current.tags.readings).toEqual([
      { point: other, flashTick: 0 },
      { point: newer, flashTick: 1 },
      { point: { ...seed, device: 'another' }, flashTick: 1 },
    ])
    expect(result.current.trendSamples.map((s) => s.value)).toEqual([3])
  })

  it('allows an authoritative re-add with a reset clock but not an older partial seed', async () => {
    const discovered = vi.fn()
    const { result, rerender } = renderReconcile(discovered)
    const a = pt('temp', 1)
    const reset = { ...a, timestamp: '2025-01-01T00:00:00Z' }
    rerender(snapshot(a))
    rerender(snapshot())
    rerender({ ...snapshot(reset), complete: false })
    expect(result.current.tags.keys).toEqual([])
    expect(discovered).not.toHaveBeenCalled()
    rerender(snapshot(reset))
    expect(result.current.tags.readings).toEqual([{ point: reset, flashTick: 0 }])
    expect(discovered).toHaveBeenCalledExactlyOnceWith(1)
    const send = socketArgs[0][2] as (point: DataPoint) => void
    const next = { ...reset, value: 2, timestamp: '2025-01-01T00:00:00.000000001Z' }
    act(() => send(next))
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(result.current.tags.readings).toEqual([{ point: next, flashTick: 1 }])
  })

  it('starts a remounted station without the prior station’s removal watermarks', async () => {
    const a = pt('temp', 1)
    const first = renderReconcile()
    first.rerender(snapshot(a))
    first.rerender(snapshot())
    first.unmount()
    const { result } = renderReconcile()
    const send = socketArgs[1][2] as (point: DataPoint) => void
    act(() => send(a))
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(result.current.tags.readings).toEqual([{ point: a, flashTick: 1 }])
  })

  it('keeps pending readings and ticks but not pending trend samples across a driver change', async () => {
    const { result, rerender } = renderHook(
      (driver: string) => useTagExplorerStream({ snapshot: undefined, selectedDriver: driver }),
      { initialProps: 'plc1' },
    )
    const send = socketArgs[0][2] as (point: DataPoint) => void
    act(() => {
      result.current.setTrendTag(TREND_POINT)
      send({ ...TREND_POINT, value: 3 })
      send({ ...TREND_POINT, value: 7 })
    })
    rerender('plc2')
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(readingFor(result.current.tags, tagKey(TREND_POINT))).toEqual({
      point: { ...TREND_POINT, value: 7 },
      flashTick: 2,
    })
    expect(result.current.stream.lastFrameAt).toBeNull()
    expect(result.current.trendSamples).toEqual([])
  })

  it('reuses unchanged snapshots, keeping ticks and the live payload on a staleness-only refresh', async () => {
    const { result, rerender } = renderReconcile()
    const send = socketArgs[0][2] as (point: DataPoint) => void
    const a = pt('a', 1)
    rerender(snapshot(a))
    act(() => send({ ...a, value: 22, quality: 1 }))
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    const live = result.current.tags
    rerender(snapshot(a))
    expect(result.current.tags).toBe(live)
    rerender(snapshot({ ...a, is_stale: true }))
    expect(readingFor(result.current.tags, tagKey(a))).toEqual({
      point: { ...a, value: 22, quality: 1, is_stale: true },
      flashTick: 1,
    })
    expect(readingFor(live, tagKey(a))?.point.is_stale).toBeUndefined()
  })

  it('accepts newer samples and refreshed staleness but not an older value', () => {
    const { result, rerender } = renderReconcile()
    const a = pt('temp', 1)
    const fresh = { ...a, timestamp: '2026-01-01T12:00:01Z', value: 2 }
    rerender(snapshot(a))
    rerender(snapshot(fresh))
    rerender(snapshot(a))
    expect(readingFor(result.current.tags, tagKey(a))?.point).toEqual(fresh)
    rerender(snapshot({ ...fresh, is_stale: true }))
    expect(readingFor(result.current.tags, tagKey(a))?.point.is_stale).toBe(true)
  })
})
