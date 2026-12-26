import { AlertCircle, CheckCircle2, X } from 'lucide-react'
import type React from 'react'
import { useEffectEvent, useLayoutEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useFeedbackMotion } from '@/hooks/useFeedbackMotion'
import { cn } from '@/lib/cn'

/** Each fresh status object represents one operation, even when its text repeats. */
export interface OperationResultStatus {
  type: 'success' | 'error'
  text: string
}

interface OperationResultProps {
  /** Current operation outcome; null closes the strip. */
  status: OperationResultStatus | null
  /**
   * Operation context: a short label naming the operation — e.g.
   * the card/section title — so the strip is self-describing when several
   * operations can land on one page.
   */
  context?: React.ReactNode
  /** ms before the strip auto-fades; 0 disables the auto-fade. Default 5000. */
  autoDismissMs?: number
  /** Called once at the local dismissal deadline or on close, before any visual exit. */
  onDismiss?: () => void
}

const DEFAULT_AUTO_DISMISS_MS = 5000

export const OperationResult: React.FC<OperationResultProps> = ({
  status,
  context,
  autoDismissMs = DEFAULT_AUTO_DISMISS_MS,
  onDismiss,
}) => {
  const { t } = useTranslation()
  const [hiddenFor, setHiddenFor] = useState<OperationResultStatus | null>(null)
  const visible = status === hiddenFor ? null : status
  const [strip, setStrip] = useState({ status: visible, key: 0 })
  if (hiddenFor && hiddenFor !== status) setHiddenFor(null)
  if (visible && visible !== strip.status) {
    setStrip({ status: visible, key: strip.key + 1 })
  }

  const motion = useFeedbackMotion(!!visible, () => setStrip({ ...strip, status: null }))
  const hide = () => {
    if (!visible) return
    setHiddenFor(visible)
    onDismiss?.()
  }
  const onTimeout = useEffectEvent(hide)
  useLayoutEffect(() => {
    if (!visible || autoDismissMs <= 0) return
    const id = window.setTimeout(() => onTimeout(), autoDismissMs)
    return () => window.clearTimeout(id)
  }, [visible, autoDismissMs])

  if (!strip.status) return null
  const isError = strip.status.type === 'error'

  return (
    <div
      key={strip.key}
      {...motion}
      role={isError ? 'alert' : 'status'}
      className={cn(
        'notice-motion flex items-center gap-2 rounded-lg border p-3 text-xs',
        isError
          ? 'border-status-error/20 bg-status-error/10 text-status-error'
          : 'border-status-running/20 bg-status-running/10 text-status-running',
      )}
    >
      {isError ? (
        <AlertCircle className="h-4 w-4 shrink-0" />
      ) : (
        <CheckCircle2 className="h-4 w-4 shrink-0" />
      )}
      {context && (
        <span className="shrink-0 font-medium opacity-80">
          {context}
          <span aria-hidden className="mx-1 opacity-60">
            ·
          </span>
        </span>
      )}
      <span className="break-all flex-1">{strip.status.text}</span>
      <button
        type="button"
        disabled={!visible}
        aria-label={t('common.close')}
        onClick={hide}
        className="shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
