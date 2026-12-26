import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type React from 'react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { setActiveConnection } from '@/api/activeConnection'
import { observeUnauthorized } from '@/api/client'
import { isUnauthorized, PROBE_INTERVAL_MS, type ProbeErrorKind } from '@/api/connectionProbe'
import { activateConfigDrafts } from '@/stores/configDraftStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { PROBE_ERROR_I18N_KEYS, probeSavedInstance, useInstanceStore } from '@/stores/instanceStore'
import type { CoreCInstance } from '@/types/models'

export interface ConnectionContextValue {
  instance: CoreCInstance | null
  isConnected: boolean
  isConnecting: boolean
  /** Only a successful probe in this mounted session permits stale display. */
  lastVerifiedAt?: string
  error: string | null
  reconnect: () => void
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null)

export function useConnection(): ConnectionContextValue {
  const ctx = useContext(ConnectionContext)
  if (!ctx) throw new Error('useConnection must be used within a ConnectionProvider')
  return ctx
}

function AuthExpiredOverlay({
  instance,
  onReconnect,
}: {
  instance: CoreCInstance
  onReconnect: (secret: string) => void
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [secret, setSecret] = useState('')
  const inputId = useId()
  const canSubmit = secret.trim().length >= 8
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-4">
      <div className="page-enter w-full min-w-0 max-w-md rounded-3xl squircle border border-border bg-card p-6 space-y-4 shadow-lg">
        <div className="space-y-1.5" role="alert">
          <h2 className="text-lg font-semibold text-status-error">
            {t('connection.authExpiredTitle')}
          </h2>
          <p className="break-all">
            {instance.name} · {instance.baseUrl}
          </p>
          <p className="text-sm text-muted-foreground">{t('connection.authExpiredDesc')}</p>
        </div>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (canSubmit) onReconnect(secret.trim())
          }}
        >
          <div className="space-y-1.5">
            <label htmlFor={inputId} className="text-sm font-medium">
              {t('instances.secretToken')}
            </label>
            <input
              id={inputId}
              type="password"
              autoComplete="off"
              data-1p-ignore="true"
              aria-describedby={`${inputId}-help`}
              className="flex h-10 w-full rounded-md border border-input bg-muted/40 px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
            <p id={`${inputId}-help`} className="text-xs text-muted-foreground">
              {t('instances.secretMin')}
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="pressable min-h-10 rounded-full border border-border bg-card px-5 text-sm font-semibold hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('connection.backToInstances')}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="pressable btn-lime min-h-10 rounded-full px-5 text-sm font-semibold text-primary-foreground focus-visible:ring-2 disabled:opacity-50"
            >
              {t('connection.reconnect')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function sessionTarget(instance?: CoreCInstance) {
  if (!instance) return undefined
  const { id, baseUrl, secret, useProxy, connectLater } = instance
  return { id, baseUrl, secret, useProxy, connectLater }
}

/** A changed endpoint, mode or credential starts a fresh session synchronously,
 * before children or their portals can render the previous query cache. */
export const ConnectionProvider: React.FC<{ instanceId: string; children: React.ReactNode }> = ({
  instanceId,
  children,
}) => {
  const instance = useInstanceStore((s) => s.instances.find((i) => i.id === instanceId))
  const [session, setSession] = useState(() => ({ target: sessionTarget(instance), revision: 0 }))
  const previous = session.target
  if (
    previous?.id !== instance?.id ||
    previous?.baseUrl !== instance?.baseUrl ||
    previous?.secret !== instance?.secret ||
    previous?.useProxy !== instance?.useProxy
  ) {
    setSession({ target: sessionTarget(instance), revision: session.revision + 1 })
  }
  function reauthenticate(secret: string) {
    if (!instance) return
    useInstanceStore.getState().updateInstance(instance.id, { secret })
    setSession({
      target: sessionTarget(useInstanceStore.getState().getInstance(instance.id)),
      revision: session.revision + 1,
    })
  }
  return (
    <ConnectionSession
      key={session.revision}
      target={session.target}
      instance={instance}
      onReconnect={reauthenticate}
    >
      {children}
    </ConnectionSession>
  )
}

function ConnectionSession({
  target,
  instance,
  onReconnect,
  children,
}: {
  target: ReturnType<typeof sessionTarget>
  instance?: CoreCInstance
  onReconnect: (secret: string) => void
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  const [failure, setFailure] = useState<ProbeErrorKind>()
  const [lastVerifiedAt, setLastVerifiedAt] = useState<string>()
  const [checking, setChecking] = useState(!!target)
  const retry = useRef<() => void>(() => {})
  const reconnect = useCallback(() => retry.current(), [])
  const expire = useRef<() => void>(() => {})
  const [queryClient] = useState(() => {
    function onError(error: unknown) {
      if (isUnauthorized(error)) expire.current()
    }
    return new QueryClient({
      defaultOptions: {
        queries: {
          retry: (count, error) => count < 1 && !isUnauthorized(error),
          refetchOnWindowFocus: false,
          staleTime: 3000,
        },
      },
      queryCache: new QueryCache({ onError }),
      mutationCache: new MutationCache({ onError }),
    })
  })

  // Draft ownership includes endpoint, authentication and proxy mode.
  useEffect(() => {
    if (target) activateConfigDrafts(target)
  }, [target])

  useLayoutEffect(() => {
    if (!target) return
    const owner = new AbortController()
    const { id, baseUrl, secret, useProxy } = target
    const { setConnected } = useConnectionStore.getState()
    if (target.connectLater) useInstanceStore.getState().updateInstance(id, { connectLater: false })
    let active = false
    function disconnect() {
      if (active) setActiveConnection(null)
      active = false
      setConnected(false)
    }
    function lock() {
      if (owner.signal.aborted) return
      owner.abort()
      disconnect()
      setFailure('unauthorized')
      setChecking(false)
      setLastVerifiedAt(undefined)
      useInstanceStore.getState().setProbeResult(id, false, undefined, 'unauthorized')
      queryClient.clear()
    }
    expire.current = lock
    const unsubscribe = observeUnauthorized(lock)
    async function probe(initial = false) {
      if (owner.signal.aborted) return
      setChecking(true)
      const result = await probeSavedInstance(id, owner.signal, initial)
      if (owner.signal.aborted || !result) return
      if (!result.ok && result.kind === 'unauthorized') {
        lock()
        return
      }
      if (result.ok) {
        if (!active) setActiveConnection({ instanceId: id, baseUrl, secret, useProxy })
        active = true
        setConnected(true)
        setLastVerifiedAt(new Date().toISOString())
        setFailure(undefined)
      } else {
        disconnect()
        setFailure(result.kind)
      }
      setChecking(false)
    }
    retry.current = () => {
      if (active) {
        // Invalidate any approval captured before an explicit reconnect.
        setActiveConnection({ instanceId: id, baseUrl, secret, useProxy })
      }
      void probe()
    }
    void probe(true)
    const timer = setInterval(() => void probe(), PROBE_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      owner.abort()
      unsubscribe()
      disconnect()
      queryClient.clear()
    }
  }, [target, queryClient])

  if (instance && failure === 'unauthorized')
    return <AuthExpiredOverlay instance={instance} onReconnect={onReconnect} />
  const isConnected = !!lastVerifiedAt && !failure
  const error = !instance
    ? t('connection.errInstance')
    : failure
      ? t(PROBE_ERROR_I18N_KEYS[failure])
      : null
  return (
    <ConnectionContext.Provider
      value={{
        instance: instance ?? null,
        isConnected,
        isConnecting: checking && !isConnected,
        lastVerifiedAt,
        error,
        reconnect,
      }}
    >
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ConnectionContext.Provider>
  )
}
