import { useCallback, useEffect, useRef, useState } from 'react'
import { CoreCWebSocket, makeStreamId, useWsStatusStore } from '@/api/hooks'
import {
  appendTrendSamples,
  insertPauseGap,
  MAX_TREND_SAMPLES,
  type TrendSample,
  tagKey,
  trendSample,
} from '@/lib/tagExplorer'
import type { DataPoint, WSStatus } from '@/types/models'
import { dataPointSchema, type TagSnapshot } from '@/types/tagSnapshot'

interface UseTagExplorerStreamOptions {
  snapshot: TagSnapshot | undefined
  /** Explicit scope distinguishes a driver literally named “all” from the unfiltered view. */
  selectedDriver: string
  allDrivers?: boolean
  /** Called with the number of tags a snapshot reconcile DISCOVERED
   * (filled keys the live map lacked) — the initial seed does not fire
   * it. Wire it to a transient "new tags" notice. */
  onTagsDiscovered?: (count: number) => void
  onReconnect?: () => void
}

export interface TagStreamState {
  status: WSStatus
  /** Last valid point received on this subscription, not a handshake. */
  lastFrameAt: number | null
  receivedSinceOpen: boolean
}

const initialStream: TagStreamState = {
  status: 'connecting',
  lastFrameAt: null,
  receivedSinceOpen: false,
}

interface UseTagExplorerStreamResult {
  stream: TagStreamState
  /** Live tag map keyed by the same tuple as the snapshot. */
  tagMap: Record<string, DataPoint>
  /** Per-row flash tick; bumping retriggers the row's flash animation. */
  flashTick: Record<string, number>
  /** Buffered trend samples for the open drawer's chart. */
  trendSamples: TrendSample[]
  /** Direct setter for seeding/resetting trend samples on open/close. */
  setTrendSamples: React.Dispatch<React.SetStateAction<TrendSample[]>>
  /** Drop staged trend samples so a pending RAF can't leak them into a new
   *  trend session. Does NOT cancel the shared RAF (tag/flash flushes remain
   *  valid). */
  discardPendingTrend: () => void
  /** The tag currently shown in the trend drawer. */
  trendTag: DataPoint | null
  /** Set the trend tag. Updates the internal ref synchronously so the WS
   *  onmessage callback sees the new value on the very next message —
   *  without the one-tick lag a passive effect would introduce. */
  setTrendTag: (tag: DataPoint | null) => void
  /** Whether the trend chart is paused (stops staging new samples). */
  trendPaused: boolean
  /** Toggle pause/resume for the trend chart. */
  setTrendPaused: React.Dispatch<React.SetStateAction<boolean>>
}

/**
 * Live tag stream state for TagExplorerPage.
 *
 * Owns the high-frequency `/tags/stream` WebSocket subscription, the
 * rAF-batched merge into the tag map, the per-row flash-tick counters, and the
 * buffered trend samples for the open drawer. Only a complete snapshot can
 * remove points in its scope, and frames received during a fetch take priority.
 */
export function useTagExplorerStream({
  snapshot,
  selectedDriver,
  allDrivers = selectedDriver === 'all',
  onTagsDiscovered,
  onReconnect,
}: UseTagExplorerStreamOptions): UseTagExplorerStreamResult {
  const [stream, setStream] = useState<TagStreamState>(initialStream)
  const reconnectRef = useRef(onReconnect)
  useEffect(() => {
    reconnectRef.current = onReconnect
  }, [onReconnect])
  const [tagMap, setTagMap] = useState<Record<string, DataPoint>>({})
  const currentTags = useRef(tagMap)
  const streamTimes = useRef(new Map<string, number>())
  const [flashTick, setFlashTick] = useState<Record<string, number>>({})
  const [trendSamples, setTrendSamples] = useState<TrendSample[]>([])

  // The trend tag and a ref mirror. The WS onmessage callback (bound once per
  // driver change) reads the ref to stage live samples without a stale closure.
  // setTrendTag updates the ref synchronously to avoid the one-tick lag a
  // passive effect would introduce.
  const [trendTag, setTrendTagState] = useState<DataPoint | null>(null)
  const trendTagRef = useRef<DataPoint | null>(null)
  const setTrendTag = useCallback((tag: DataPoint | null) => {
    trendTagRef.current = tag
    setTrendTagState(tag)
  }, [])

  // Pause/resume the trend chart. When paused, the WS callback skips staging
  // new trend samples so the operator can inspect a frozen snapshot.
  // On RESUME after a real pause, a value-less GAP sample is appended one
  // second after the last real sample: lightweight-charts breaks the
  // line there, so the paused period renders blank instead of a straight
  // line fabricating the missing data.
  const [trendPaused, setTrendPaused] = useState(false)
  const trendPausedRef = useRef(false)
  useEffect(() => {
    if (trendPaused) {
      trendPausedRef.current = true
      return
    }
    if (!trendPausedRef.current) return
    trendPausedRef.current = false
    setTrendSamples((prev) => {
      const next = insertPauseGap(prev)
      return next.length > MAX_TREND_SAMPLES ? next.slice(next.length - MAX_TREND_SAMPLES) : next
    })
  }, [trendPaused])

  const pendingTagsRef = useRef<Map<string, DataPoint>>(new Map())
  const pendingFlashRef = useRef<Map<string, number>>(new Map())
  // Both the animation frame and the REST effect drain the same pending points.
  // A response between two frames must not lose or resurrect a staged update.
  const takeLiveMap = useCallback(() => {
    const next = { ...currentTags.current }
    for (const [k, point] of pendingTagsRef.current) next[k] = point
    pendingTagsRef.current.clear()
    return next
  }, [])
  const lastSnapshot = useRef<TagSnapshot | undefined>(undefined)
  useEffect(() => {
    if (!snapshot || snapshot === lastSnapshot.current) return
    const first = !lastSnapshot.current
    lastSnapshot.current = snapshot
    const next = takeLiveMap()
    const seen = new Set<string>()
    let discovered = 0
    const updatedDuringFetch = (key: string) =>
      (streamTimes.current.get(key) ?? -1) >= snapshot.startedAt
    for (const point of snapshot.points) {
      const key = tagKey(point)
      seen.add(key)
      const live = next[key]
      if (!live) {
        next[key] = point
        discovered++
      } else if (!updatedDuringFetch(key)) {
        if (Date.parse(point.timestamp) > Date.parse(live.timestamp)) next[key] = point
        else if (point.timestamp === live.timestamp && point.is_stale !== live.is_stale) {
          next[key] = { ...live, is_stale: point.is_stale }
        }
      }
    }
    if (snapshot.complete) {
      const driver = snapshot.scope.driver
      const removed: string[] = []
      for (const key of Object.keys(next)) {
        if (driver && next[key].driver !== driver) continue
        if (seen.has(key) || updatedDuringFetch(key)) continue
        delete next[key]
        streamTimes.current.delete(key)
        pendingFlashRef.current.delete(key)
        removed.push(key)
      }
      if (removed.length) {
        setFlashTick((prev) => {
          const ticks = { ...prev }
          for (const key of removed) delete ticks[key]
          return ticks
        })
      }
    }
    currentTags.current = next
    setTagMap(next)
    if (!first && discovered > 0) onTagsDiscovered?.(discovered)
  }, [snapshot, onTagsDiscovered, takeLiveMap])
  // Trend samples flush in the same RAF as the tag/flash updates.
  const pendingTrendRef = useRef<TrendSample[]>([])
  const flushRef = useRef<number | null>(null)
  // Discard staged trend samples so they cannot leak into a different trend
  // session (openTrend/closeTrend/re-sub). We do NOT cancel the shared RAF
  // here because it also flushes pending tag/flash updates — those remain
  // valid. Clearing the trend buffer is enough: the RAF fires, finds an empty
  // trend buffer, and skips the trend flush.
  const discardPendingTrend = useCallback(() => {
    pendingTrendRef.current = []
  }, [])
  const scheduleFlush = useCallback(() => {
    if (flushRef.current !== null) return // a frame is already scheduled
    flushRef.current = requestAnimationFrame(() => {
      flushRef.current = null
      // Snapshot then clear outside the updater so the updater stays pure.
      if (pendingTagsRef.current.size > 0) {
        const next = takeLiveMap()
        currentTags.current = next
        setTagMap(next)
      }
      if (pendingFlashRef.current.size > 0) {
        const entries = Array.from(pendingFlashRef.current)
        pendingFlashRef.current.clear()
        setFlashTick((prev) => {
          const next = { ...prev }
          for (const [k, v] of entries) next[k] = (prev[k] ?? 0) + v
          return next
        })
      }
      if (pendingTrendRef.current.length > 0) {
        const staged = pendingTrendRef.current
        pendingTrendRef.current = []
        // Same-second updates coalesce into the existing sample (last
        // value wins, real timestamp).
        setTrendSamples((prev) => appendTrendSamples(prev, staged))
      }
    })
  }, [takeLiveMap])

  // Subscribe to real-time /tags/stream. The stream pushes ONE DataPoint per
  // message; merge by composite key so same-name tags across drivers/devices
  // don't collide. Also bump the row's flash tick and buffer trend samples for
  // the tag currently shown in the drawer (if numeric).
  //
  // The socket reports its connection status into the global wsStatusStore.
  // Message activity pings the store's "last update" timestamp (throttled
  // inside the store); limiter drops feed the rate-limit hint.
  useEffect(() => {
    const id = makeStreamId('tags-stream')
    let ws: CoreCWebSocket<unknown> | null = null
    const statusStore = useWsStatusStore.getState()
    const sink = statusStore.registerStream(id)
    let disposed = false
    let needsSnapshot = false
    let lastFrameAt: number | null = null
    let receivedSinceOpen = false
    setStream(initialStream)
    statusStore.attachReconnect(id, () => ws?.reconnect())
    ws = new CoreCWebSocket<unknown>(
      '/tags/stream',
      allDrivers ? {} : { driver: selectedDriver },
      (raw) => {
        if (disposed) return
        const parsed = dataPointSchema.safeParse(raw)
        if (!parsed.success) return
        const point = parsed.data
        if (!allDrivers && point.driver !== selectedDriver) return
        statusStore.touchStream(id)
        const now = Date.now()
        if (
          !receivedSinceOpen ||
          Math.floor(now / 1000) !== Math.floor((lastFrameAt ?? 0) / 1000)
        ) {
          setStream({ status: 'open', lastFrameAt: now, receivedSinceOpen: true })
        }
        receivedSinceOpen = true
        lastFrameAt = now
        const key = tagKey(point)
        const previous = pendingTagsRef.current.get(key) ?? currentTags.current[key]
        if (previous && Date.parse(point.timestamp) < Date.parse(previous.timestamp)) return
        streamTimes.current.set(key, performance.now())
        pendingTagsRef.current.set(key, point)
        pendingFlashRef.current.set(key, (pendingFlashRef.current.get(key) ?? 0) + 1)
        scheduleFlush()

        const sel = trendTagRef.current
        if (sel && !trendPausedRef.current && tagKey(sel) === key) {
          const sample = trendSample(point)
          if (sample) pendingTrendRef.current.push(sample)
        }
      },
      (status) => {
        if (disposed) return
        sink(status)
        if (status !== 'open') {
          if (status !== 'connecting' || receivedSinceOpen) needsSnapshot = true
          receivedSinceOpen = false
        } else if (needsSnapshot) {
          needsSnapshot = false
          reconnectRef.current?.()
        }
        setStream({ status, lastFrameAt, receivedSinceOpen })
      },
      (dropped) => statusStore.reportDropped(id, dropped),
    )
    return () => {
      disposed = true
      ws?.destroy()
      statusStore.unregisterStream(id)
      // Cancel a pending frame so we never setState after unmount/re-sub.
      if (flushRef.current !== null) {
        cancelAnimationFrame(flushRef.current)
        flushRef.current = null
      }
      // Discard trend samples staged for the previous stream so they cannot
      // leak into the new driver's trend session.
      discardPendingTrend()
    }
  }, [allDrivers, selectedDriver, scheduleFlush, discardPendingTrend])

  return {
    stream,
    tagMap,
    flashTick,
    trendSamples,
    setTrendSamples,
    discardPendingTrend,
    trendTag,
    setTrendTag,
    trendPaused,
    setTrendPaused,
  }
}
