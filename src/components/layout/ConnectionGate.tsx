/**
 * ConnectionGate — inside ConnectionProvider, waits for the connection probe
 * to finish before rendering children. Shows a loading state while
 * connecting, or a failure screen if the connection failed.
 *
 * The failure line shows the TRANSLATED probe verdict — the context
 * classifies failures into kinds (unauthorized/unreachable/timeout, and the
 * missing-instance case) and resolves the language-pack keys itself; the
 * technical detail (which endpoint/address was probed) is demoted into a
 * collapsed "technical details" fold so it stays available without being
 * the headline.
 *
 * The failure screen carries the instance name, a retry, "edit this
 * instance" (homepage edit dialog via?edit=), and "back to instances".
 */
import { useId, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { usePageLabel } from '@/components/layout/RouteIdentity'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useConnection } from '@/contexts/ConnectionContext'

function GateScope() {
  const { instance } = useConnection()
  const page = usePageLabel()
  return instance ? (
    <p className="text-sm [overflow-wrap:anywhere]">
      <bdi>{instance.name}</bdi> · {page}
    </p>
  ) : null
}

const GateLoading: React.FC = () => {
  const { t } = useTranslation()
  return (
    <div
      className="flex flex-col items-center justify-center h-full min-h-[50vh] gap-2"
      role="status"
      aria-label={t('common.loading')}
    >
      <GateScope />
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-3 w-28" />
    </div>
  )
}

function StaleNotice({ at }: { at: string }) {
  const { t } = useTranslation()
  const { reconnect, error, isConnecting } = useConnection()
  const title = useId()
  const notice = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = notice.current
    if (!dialog) return
    // The top layer also blocks dialogs and menus portalled outside the shell.
    // Capture shortcuts before global hotkeys or a portal's event handlers run.
    function guard(event: Event) {
      if (event.target instanceof Node && dialog?.contains(event.target)) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const events = ['click', 'pointerdown', 'keydown', 'submit']
    for (const type of events) window.addEventListener(type, guard, true)
    if (dialog.showModal) dialog.showModal()
    else dialog.open = true
    return () => {
      for (const type of events) window.removeEventListener(type, guard, true)
      dialog.close?.()
    }
  }, [])
  return (
    <dialog
      ref={notice}
      aria-labelledby={title}
      onCancel={(e) => e.preventDefault()}
      className="fixed inset-0 m-auto max-w-[min(28rem,90vw)] rounded-xl border border-border bg-card p-5 text-foreground shadow-lg backdrop:bg-background/30 pointer-events-auto"
    >
      <GateScope />
      <h2 id={title} className="font-semibold">
        {t('connection.staleTitle')}
      </h2>
      <p className="my-2 text-sm">
        {t('connection.staleWork', { time: new Date(at).toLocaleString() })}
      </p>
      <p role="status" className="text-sm">
        {isConnecting ? t('common.connecting') : error}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="button" disabled={isConnecting} onClick={reconnect}>
          {t('common.retry')}
        </Button>
        <Button type="button" variant="outline" asChild>
          <Link to="/">{t('connection.backToInstances')}</Link>
        </Button>
      </div>
    </dialog>
  )
}

export const ConnectionGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useTranslation()
  const { instance, isConnecting, isConnected, error, reconnect, lastVerifiedAt } = useConnection()

  if (instance && (isConnected || lastVerifiedAt)) {
    return (
      <>
        <div className="contents" inert={!isConnected}>
          {children}
        </div>
        {!isConnected && lastVerifiedAt && <StaleNotice at={lastVerifiedAt} />}
      </>
    )
  }

  if (isConnecting && !isConnected) {
    return <GateLoading />
  }

  if (!isConnected && error) {
    // Instance went missing (e.g. cleared from another tab): the context
    // already localizes this via connection.errInstance — render it as the
    // headline; the name-based title and the edit escape need an instance.
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4 max-w-md mx-auto px-4 text-center">
        <h2 className="text-xl font-semibold text-status-error">
          {instance ? t('connection.gateTitle', { name: instance.name }) : error}
        </h2>
        {instance && (
          <>
            <p className="text-sm text-muted-foreground">{error}</p>
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer select-none hover:text-foreground">
                {t('connection.technicalDetails')}
              </summary>
              {/* The probe that failed: authenticated GET /stats against the
                  configured address — enough to debug DNS/ports without
                  surfacing raw backend strings as UI copy. */}
              <code className="block mt-1 font-mono break-all">GET {instance.baseUrl}/stats</code>
            </details>
          </>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button type="button" onClick={reconnect}>
            {t('common.retry')}
          </Button>
          {instance && (
            <Button variant="outline" type="button" asChild>
              <Link to={`/?edit=${instance.id}`}>{t('connection.editInstance')}</Link>
            </Button>
          )}
          <Button variant="outline" type="button" asChild>
            <Link to="/">{t('connection.backToInstances')}</Link>
          </Button>
        </div>
      </div>
    )
  }

  return <GateLoading />
}
