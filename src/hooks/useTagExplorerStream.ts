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
import {
  createTagWatermarks,
  emptyTagInventory,
  readingFor,
  reconcileTags,
  type TagInventory,
  type TagReading,
  updateTags,
} from '@/lib/tagInventory'
import { compareTagTimestamps } from '@/lib/tagTime'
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
  tags: TagInventory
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
  const [tags, setTags] = useState(emptyTagInventory)
  const currentTags = useRef(tags)
  const streamTimes = useRef(new Map<string, number>())
  // Station sessions remount the explorer; driver changes and reconnects keep its inventory.
  const [watermarks] = useState(createTagWatermarks)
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

  const pendingTagsRef = useRef(new Map<string, TagReading>())
  // A snapshot arriving between frames must include staged data and its flash count.
  const takeLiveTags = useCallback(() => {
    const next = updateTags(currentTags.current, pendingTagsRef.current)
    pendingTagsRef.current.clear()
    return next
  }, [])
  const lastSnapshot = useRef<TagSnapshot | undefined>(undefined)
  useEffect(() => {
    if (!snapshot || snapshot === lastSnapshot.current) return
    const first = !lastSnapshot.current
    lastSnapshot.current = snapshot
    const next = reconcileTags(takeLiveTags(), snapshot, streamTimes.current, watermarks)
    for (const key of next.removed) streamTimes.current.delete(key)
    currentTags.current = next.tags
    setTags(next.tags)
    if (!first && next.discovered > 0) onTagsDiscovered?.(next.discovered)
  }, [snapshot, onTagsDiscovered, takeLiveTags, watermarks])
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
        const next = takeLiveTags()
        currentTags.current = next
        setTags(next)
      }
      if (pendingTrendRef.current.length > 0) {
        const staged = pendingTrendRef.current
        pendingTrendRef.current = []
        // Same-second updates coalesce into the existing sample (last
        // value wins, real timestamp).
        setTrendSamples((prev) => appendTrendSamples(prev, staged))
      }
    })
  }, [takeLiveTags])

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
    // A driver switch changes the subscription, not the all-driver inventory.
    if (pendingTagsRef.current.size) scheduleFlush()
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
        const key = tagKey(point)
        const previous = pendingTagsRef.current.get(key) ?? readingFor(currentTags.current, key)
        const receivedAt = performance.now()
        if (!previous && !watermarks.accept(key, point.timestamp, receivedAt)) return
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
        if (previous && compareTagTimestamps(point.timestamp, previous.point.timestamp) < 0) return
        streamTimes.current.set(key, receivedAt)
        pendingTagsRef.current.set(key, { point, flashTick: (previous?.flashTick ?? 0) + 1 })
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
  }, [allDrivers, selectedDriver, scheduleFlush, discardPendingTrend, watermarks])

  return {
    stream,
    tags,
    trendSamples,
    setTrendSamples,
    discardPendingTrend,
    trendTag,
    setTrendTag,
    trendPaused,
    setTrendPaused,
  }
}
