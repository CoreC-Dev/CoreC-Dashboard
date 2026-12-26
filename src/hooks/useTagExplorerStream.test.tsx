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
    expect(Object.keys(result.current.tagMap)).toHaveLength(2)
    expect(onTagsDiscovered).not.toHaveBeenCalled()
  })

  it('adds and removes points once even when a snapshot is rendered twice', () => {
    const discovered = vi.fn()
    const { result, rerender } = renderReconcile(discovered)
    rerender(snapshot(pt('a', 1), pt('b', 2)))
    const second = snapshot(pt('b', 2), pt('c', 3))
    rerender(second)
    rerender(second)
    expect(Object.values(result.current.tagMap)).toEqual(second.points)
    expect(discovered).toHaveBeenCalledExactlyOnceWith(1)
  })

  it('keeps every driver/device identity and only prunes inside a complete scope', () => {
    const { result, rerender } = renderReconcile()
    const a = pt('temp', 1)
    const b = { ...a, driver: 'plc2' }
    const c = { ...b, device: 'meter' }
    rerender(snapshot(a, b, c))
    rerender({ ...snapshot(a), complete: false })
    expect(Object.values(result.current.tagMap)).toEqual([a, b, c])
    rerender({ ...snapshot(c), scope: { driver: 'plc2' } })
    expect(Object.values(result.current.tagMap)).toEqual([a, c])
    rerender(snapshot())
    expect(result.current.tagMap).toEqual({})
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
    expect(result.current.tagMap[tagKey(a)]?.value).toBe(42)
    expect(result.current.tagMap[tagKey(b)]).toEqual(b)
    expect(Object.keys(result.current.tagMap)).toHaveLength(2)
    rerender({ ...snapshot(), startedAt: performance.now() + 1 })
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(result.current.tagMap).toEqual({})
    expect(result.current.flashTick).toEqual({})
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
    expect(result.current.tagMap[tagKey(TREND_POINT)]?.value).toBe(222)
    rerender('plc2')
    act(() => first({ ...TREND_POINT, value: 111, timestamp: '2026-01-01T12:00:03Z' }))
    expect(result.current.stream.lastFrameAt).toBeNull()
    expect(result.current.tagMap[tagKey(TREND_POINT)]?.value).toBe(222)
  })

  it('accepts newer samples and refreshed staleness but not an older value', () => {
    const { result, rerender } = renderReconcile()
    const a = pt('temp', 1)
    const fresh = { ...a, timestamp: '2026-01-01T12:00:01Z', value: 2 }
    rerender(snapshot(a))
    rerender(snapshot(fresh))
    rerender(snapshot(a))
    expect(result.current.tagMap[tagKey(a)]).toEqual(fresh)
    rerender(snapshot({ ...fresh, is_stale: true }))
    expect(result.current.tagMap[tagKey(a)].is_stale).toBe(true)
  })
})
