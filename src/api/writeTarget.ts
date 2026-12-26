import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { resolveProxyMode } from '@/api/proxyMode'
import { WriteFailure } from '@/lib/writeValidation'

/** Connection identity is opaque to approval UIs and receipts. */
export interface WriteTarget {
  readonly instanceId: string
  readonly label: string
  readonly scope: symbol
}

let navigation = 0
export function invalidateWriteTargets() {
  navigation++
}
if (typeof window !== 'undefined') {
  // React may not have unmounted the old page yet. Back/forward can even
  // restore the exact same URL, so checking the address alone isn't enough.
  for (const event of ['pagehide', 'popstate', 'hashchange', 'offline']) {
    window.addEventListener(event, invalidateWriteTargets, true)
  }
}

const scopes = new Map<string, symbol>()
export function writeScope(): symbol | undefined {
  const conn = getActiveConnection()
  if (!conn) return undefined
  const url = new URL(conn.baseUrl)
  const key = JSON.stringify([
    conn.instanceId,
    url.origin,
    url.pathname,
    resolveProxyMode(conn.useProxy),
  ])
  let scope = scopes.get(key)
  if (!scope) {
    scope = Symbol()
    scopes.set(key, scope)
  }
  return scope
}

const guards = new WeakMap<WriteTarget, () => boolean>()

export function captureWriteTarget(signal?: AbortSignal): WriteTarget {
  const conn = getActiveConnection()
  const scope = writeScope()
  if (!conn || !scope || signal?.aborted) throw new WriteFailure('unsent', 'targetChanged')
  const epoch = getConnectionGeneration()
  const at = navigation
  const location = globalThis.location?.href
  const target = Object.freeze({
    instanceId: conn.instanceId,
    scope,
    label: `${conn.instanceId} · ${new URL(conn.baseUrl).origin} · ${resolveProxyMode(conn.useProxy)}`,
  })
  guards.set(
    target,
    () =>
      !signal?.aborted &&
      epoch === getConnectionGeneration() &&
      navigation === at &&
      location === globalThis.location?.href &&
      scope === writeScope(),
  )
  return target
}

export function isWriteTargetCurrent(target: WriteTarget): boolean {
  return guards.get(target)?.() === true && globalThis.navigator?.onLine !== false
}

export function assertCurrentTarget(target: WriteTarget): void {
  if (!isWriteTargetCurrent(target)) throw new WriteFailure('unsent', 'targetChanged')
}
