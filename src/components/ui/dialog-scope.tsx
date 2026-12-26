import { createContext, useContext, useRef } from 'react'
import { cn } from '@/lib/cn'

type AutoFocus = {
  onOpenAutoFocus?: (event: Event) => void
  onCloseAutoFocus?: (event: Event) => void
}

/** Controlled dialogs often have no Radix Trigger. Capture the real opener
 * before autofocus, resolving a transient menu item to its persistent button. */
export function useDialogFocus({ onOpenAutoFocus, onCloseAutoFocus }: AutoFocus) {
  const origin = useRef<HTMLElement | null>(null)
  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement
      const triggerId = active?.closest('[role="menu"]')?.getAttribute('aria-labelledby')
      origin.current = triggerId
        ? document.getElementById(triggerId)
        : active instanceof HTMLElement && active !== document.body
          ? active
          : null
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus(event: Event) {
      onCloseAutoFocus?.(event)
      if (event.defaultPrevented) return
      // A route change or a second dialog may already have placed focus.
      if (document.activeElement !== document.body) {
        event.preventDefault()
        return
      }
      const target = origin.current
      if (!target?.isConnected || target.closest('[inert], [data-state="closed"][role="dialog"]'))
        return
      event.preventDefault()
      target.focus({ preventScroll: true })
    },
  }
}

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
