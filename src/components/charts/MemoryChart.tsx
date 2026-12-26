import { Pause, Play } from 'lucide-react'
import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ChartLegend } from '@/components/charts/ChartLegend'
import { ChartStatusOverlay } from '@/components/charts/ChartStatusOverlay'
import { useLiveChartStream } from '@/hooks/useLiveChartStream'
import { formatNumber } from '@/lib/utils'
import { memoryFrameSchema } from '@/types/api'

// memo'd so a parent re-render (e.g. DashboardPage polling useStats) doesn't
// re-render this chart unless its (empty) props change. The chart drives its
// own updates via the /memory WebSocket, so it has nothing to gain from a
// parent re-render.
export const MemoryChart = memo(function MemoryChart() {
  const { t } = useTranslation()

  // Shared live-stream scaffolding: status mirror + rolling window +
  // disconnect-once (chart-freeze) semantics live in the hook; this chart
  // keeps only the memory-frame → point mapping.
  const { data, disconnected } = useLiveChartStream<
    unknown,
    { time: string; allocMb: number; sysMb: number }
  >('/memory', (frame, time) => {
    const parsed = memoryFrameSchema.safeParse(frame)
    if (!parsed.success) return null
    return {
      time,
      allocMb: Number((parsed.data.alloc / (1024 * 1024)).toFixed(2)),
      sysMb: Number((parsed.data.sys / (1024 * 1024)).toFixed(2)),
    }
  })
  const [paused, setPaused] = useState(false)
  const [frozen, setFrozen] = useState<typeof data | null>(null)
  const shown = paused ? (frozen ?? data) : data
  const shownLast = shown.at(-1)

  return (
    <>
      <ChartLegend
        items={[
          {
            label: t('dashboard.heapAllocMb'),
            color: 'hsl(var(--chart-1))',
            value: shownLast ? formatNumber(shownLast.allocMb) : undefined,
          },
          {
            label: t('dashboard.sysMemMb'),
            color: 'hsl(var(--chart-2))',
            dash: '4 4',
            value: shownLast ? formatNumber(shownLast.sysMb) : undefined,
          },
        ]}
        action={
          <button
            type="button"
            onClick={() => {
              if (paused) {
                setPaused(false)
                setFrozen(null)
              } else {
                setFrozen(data)
                setPaused(true)
              }
            }}
            aria-label={paused ? t('dashboard.resume') : t('dashboard.pause')}
            disabled={!paused && data.length === 0}
            aria-pressed={paused}
            className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
          </button>
        }
      />
      <div className="relative w-full h-56 pt-2">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={shown} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
            <CartesianGrid
              vertical={false}
              strokeDasharray="4 6"
              stroke="hsl(var(--border))"
              opacity={0.8}
            />
            <XAxis
              dataKey="time"
              axisLine={false}
              tickLine={false}
              tickMargin={10}
              minTickGap={28}
              tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
            />
            <YAxis
              axisLine={false}
              tickLine={false}
              width={68}
              unit="MiB"
              tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
            />
            <Tooltip
              cursor={{
                stroke: 'hsl(var(--muted-foreground) / 0.35)',
                strokeDasharray: '4 4',
              }}
              contentStyle={{
                backgroundColor: 'hsl(var(--popover))',
                borderColor: 'hsl(var(--border))',
                borderRadius: '12px',
                boxShadow: 'var(--shadow-panel)',
                fontSize: '12px',
                padding: '8px 10px',
              }}
              labelStyle={{ color: 'hsl(var(--muted-foreground))', marginBottom: 2 }}
              itemStyle={{ padding: 0, color: 'hsl(var(--popover-foreground))' }}
            />
            <Line
              type="monotone"
              dataKey="allocMb"
              name={t('dashboard.heapAllocMb')}
              stroke="hsl(var(--chart-1))"
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="sysMb"
              name={t('dashboard.sysMemMb')}
              stroke="hsl(var(--chart-2))"
              strokeWidth={1.5}
              strokeDasharray="4 4"
              dot={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
        {/* Empty axes say "waiting", a silent freeze says "paused". */}
        <ChartStatusOverlay disconnected={disconnected} empty={shown.length === 0} />
      </div>
    </>
  )
})
