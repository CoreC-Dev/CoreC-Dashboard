import { useCallback, useState } from 'react'

import { useCoreCWebSocket, type WSStatus } from '@/api/hooks'

/**
 * Shared live-chart stream scaffolding: the
 * status-mirror state, the append-to-rolling-window data flow, and the
 * disconnect-once (chart-freeze) semantics are the same pattern in
 * TrafficChart and MemoryChart. One hook owns the pattern; each chart
 * keeps only its domain logic (which frames fields map to which lines).
 *
 * downOnce mirrors wsStatusStore: after an involuntary drop the chart is
 * disconnected until reopen. Store wiring lives in useCoreCWebSocket.
 */
export function useLiveChartStream<TFrame, TPoint>(
  path: string,
  toPoint: (frame: TFrame, timeStr: string) => TPoint | null,
  maxPoints = 25,
) {
  const [data, setData] = useState<TPoint[]>([])
  const [status, setStatus] = useState<WSStatus>('connecting')
  const [downOnce, setDownOnce] = useState(false)

  const onMessage = useCallback(
    (frame: TFrame) => {
      const point = toPoint(frame, new Date().toLocaleTimeString())
      if (point === null) return
      setData((prev) => {
        const next = [...prev, point]
        if (next.length > maxPoints) next.shift()
        return next
      })
    },
    [toPoint, maxPoints],
  )

  const onStatus = useCallback((s: WSStatus) => {
    setStatus(s)
    setDownOnce((prev) => (s === 'open' ? false : s === 'connecting' ? prev : true))
  }, [])

  useCoreCWebSocket<TFrame>(path, { interval: '1s' }, onMessage, onStatus)

  const disconnected = downOnce && status !== 'open'
  return { data, status, disconnected }
}
