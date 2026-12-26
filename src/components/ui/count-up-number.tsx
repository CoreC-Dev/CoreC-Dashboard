import { memo } from 'react'
import { cn } from '@/lib/cn'

interface CountUpNumberProps {
  value: number
  format?: (n: number) => string
  className?: string
}

/** Never manufacture intermediate readings. Acknowledge only visible changes,
 * not every poll (including those below the displayed precision). */
export const CountUpNumber = memo(function CountUpNumber({
  value,
  format = (n) => Math.round(n).toLocaleString(),
  className,
}: CountUpNumberProps) {
  const text = Number.isFinite(value) ? format(value) : '—'
  return (
    <span key={text} className={cn('tnum value-received', className)}>
      {text}
    </span>
  )
})
