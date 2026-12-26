import { Pause, Play } from 'lucide-react'
import { memo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ChartLegend } from '@/components/charts/ChartLegend'
import { ChartStatusOverlay } from '@/components/charts/ChartStatusOverlay'
import { useLiveChartStream } from '@/hooks/useLiveChartStream'
import { formatNumber } from '@/lib/utils'
import { trafficRateFrameSchema } from '@/types/api'

interface TrafficPoint {
  time: string
  read: number
  publish: number
  dropped: number
}

const series = [
  { key: 'read', label: 'dashboard.readPerSec', color: 'hsl(var(--chart-3))', dash: undefined },
  { key: 'publish', label: 'dashboard.publishPerSec', color: 'hsl(var(--chart-2))', dash: '6 3' },
  {
    key: 'dropped',
    label: 'diagnostics.droppedPerSec',
    color: 'hsl(var(--status-error))',
    dash: '2 3',
  },
] as const

function trafficPoint(frame: unknown, time: string): TrafficPoint | null {
  const parsed = trafficRateFrameSchema.safeParse(frame)
  if (!parsed.success) return null
  const { read_rate, publish_rate, dropped_rate } = parsed.data
  return { time, read: read_rate, publish: publish_rate, dropped: dropped_rate }
}

function rate(value: number) {
  return value > 0 && value < 0.001 ? '<0.001' : formatNumber(value)
}

export const TrafficChart = memo(function TrafficChart() {
  const { t } = useTranslation()
  const { data, disconnected } = useLiveChartStream('/traffic', trafficPoint)
  const [frozen, setFrozen] = useState<typeof data | null>(null)
  const shown = frozen ?? data
  const last = shown.at(-1)
  const items = series.map(({ key, label, color, dash }) => ({
    key,
    label: t(label),
    color,
    dash,
    value: last ? rate(last[key]) : undefined,
  }))

  return (
    <>
      <ChartLegend
        items={items}
        action={
          <button
            type="button"
            disabled={!last}
            onClick={() => setFrozen(frozen ? null : data)}
            aria-label={frozen ? t('dashboard.resume') : t('dashboard.pause')}
            aria-pressed={!!frozen}
            className="rounded p-1.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            {frozen ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
          </button>
        }
      />
      <div className="relative w-full h-56 pt-2">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={shown} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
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
              tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
            />
            <YAxis
              axisLine={false}
              tickLine={false}
              width="auto"
              tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
            />
            <Tooltip
              cursor={{
                stroke: 'hsl(var(--muted-foreground) / 0.35)',
                strokeDasharray: '4 4',
              }}
              formatter={(value) => (typeof value === 'number' ? rate(value) : '—')}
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
            {items.map(({ key, label, color, dash }) => (
              <Area
                key={key}
                type="linear"
                dataKey={key}
                name={label}
                stroke={color}
                strokeDasharray={dash}
                fill={color}
                fillOpacity={0.08}
                strokeWidth={2}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
        <ChartStatusOverlay disconnected={disconnected} empty={shown.length === 0} />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t('dashboard.internalDropsHint')}</p>
      {last && (
        <details className="mt-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {t('dashboard.trafficValues')}
          </summary>
          <div className="overflow-x-auto">
            <table className="w-full text-right tabular-nums">
              <caption className="py-1 text-left text-muted-foreground">
                {t('dashboard.trafficTiming')}
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="text-left">
                    {t('dashboard.sampleTime')}
                  </th>
                  {items.map(({ key, label }) => (
                    <th key={key} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((point, index) => (
                  <tr key={`${point.time}-${index}`}>
                    <th scope="row" className="whitespace-nowrap text-left font-normal">
                      {point.time}
                    </th>
                    {items.map(({ key }) => (
                      <td key={key} className="px-1 py-0.5">
                        {rate(point[key])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  )
})
