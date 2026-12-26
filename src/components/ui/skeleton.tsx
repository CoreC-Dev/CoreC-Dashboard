import type React from 'react'
import { cn } from '@/lib/cn'

/** Keep placeholders static individually; only the loading group breathes. */
export function Skeleton({ className }: { className?: string }): React.ReactElement {
  return <div className={cn('skeleton-shimmer rounded-md', className)} aria-hidden />
}
