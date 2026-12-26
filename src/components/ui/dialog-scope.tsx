import { createContext, useContext } from 'react'
import { cn } from '@/lib/cn'

/** Visible context for portalled surfaces whose backdrop obscures the page header. */
export const DialogScope = createContext('')

export function DialogScopeLabel({ sticky = false }: { sticky?: boolean }) {
  const label = useContext(DialogScope)
  return label ? (
    <p
      className={cn(
        'shrink-0 max-h-[20dvh] overflow-y-auto text-xs font-medium text-muted-foreground [overflow-wrap:anywhere]',
        sticky && 'sticky top-0 z-10 bg-card py-1',
      )}
    >
      {label}
    </p>
  ) : null
}
