import type React from 'react'

/** Mounted only by a real Suspense fallback. No estimate of completed work. */
export const TopProgressBar: React.FC = () => (
  <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden">
    <div className="pending-bar h-full w-1/3 bg-primary motion-reduce:hidden" />
  </div>
)
