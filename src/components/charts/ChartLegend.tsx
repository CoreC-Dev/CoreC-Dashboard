import type React from 'react'
import { cn } from '@/lib/cn'

export interface ChartLegendItem {
  label: string
  color: string
  dash?: string
  /** Latest sample — shown next to the label so the chart reads at a glance. */
  value?: string | number
}

/** Compact series legend with the current value. */
export const ChartLegend: React.FC<{
  items: ChartLegendItem[]
  action?: React.ReactNode
  className?: string
}> = ({ items, action, className }) => (
  <div
    className={cn(
      'mb-1 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-xs text-muted-foreground',
      className,
    )}
  >
    {items.map((item) => (
      <span key={item.label} className="inline-flex items-center gap-1.5">
        <svg width="18" height="6" className="shrink-0" aria-hidden="true">
          <path d="M0 3H18" stroke={item.color} strokeWidth={2.5} strokeDasharray={item.dash} />
        </svg>
        <span>{item.label}</span>
        {item.value !== undefined && (
          <span className="font-mono tnum text-foreground">{item.value}</span>
        )}
      </span>
    ))}
    {action}
  </div>
)
