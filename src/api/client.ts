import { type ActiveConnection, getActiveConnection } from '@/api/activeConnection'
import { resolveProxyMode } from '@/api/proxyMode'

export class ApiError extends Error {
  status: number
  body: string

  constructor(status: number, message: string, body = '') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

/**
 * Extracts a human-readable error message from CoreC's JSON error response
 * body (e.g. {"error":"unsupported patch key(s): [foo]"}). Falls back to the
 * raw body if it's not JSON or has no "error" field; the caller supplies the
 * final fallback string (translated) for an empty body.
 */
export function extractApiError(body: string, fallback: string): string {
  try {
    const parsed = JSON.parse(body)
    if (parsed?.error) return parsed.error
    if (typeof parsed === 'string') return parsed
  } catch {
    // body is not JSON
  }
  return body.slice(0, 200) || fallback
}

/** Observe unauthorized responses even for requests outside React Query. */
let onUnauthorized: (() => void) | undefined
export function observeUnauthorized(handler: () => void): () => void {
  onUnauthorized = handler
  return () => {
    if (onUnauthorized === handler) onUnauthorized = undefined
  }
}

/** Default request timeout — prevents hung CoreC from piling up in-flight calls. */
const DEFAULT_TIMEOUT_MS = 15_000

/** Extended request options — adds timeoutMs on top of standard RequestInit. */
export interface ApiRequestOptions extends RequestInit {
  /** Override the default 15s timeout (milliseconds). */
  timeoutMs?: number
  /** Observe metadata from the same successful response, including 204. */
  onHeaders?: (headers: Headers) => void
}

/**
 * CoreC REST API request wrapper.
 *
 * Reads connection parameters (baseUrl + secret) from the active connection
 * singleton, which is set by the ConnectionProvider when the user enters a
 * `/corec/:id/*` route.
 *
 * Adds:
 * - Bearer token auth from the active connection.
 * - AbortController-based timeout (default 15s; overridable per-call via
 *   `options.signal` — caller-managed signals are respected and NOT
 *   auto-aborted).
 * - 401 handling: throws ApiError with status 401. The ConnectionProvider
 *   reacts to these globally: its per-instance QueryCache/MutationCache
 *   onError handlers flip the provider into the auth-expired state, which
 *   renders a re-enter-key overlay — so a key that stops being accepted
 *   mid-session never leaves the operator on a frozen page with stale
 *   data and a green indicator.
 * - 204 No Content → returns undefined.
 */
export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const conn = getActiveConnection()
  if (!conn) {
    throw new ApiError(0, 'No active CoreC instance — navigate to /corec/:id/* first')
  }

  return apiRequestFor<T>(conn, path, options)
}

/** Pinned connection for probes. Never change the active session to test a target. */
export async function apiRequestFor<T = unknown>(
  conn: Omit<ActiveConnection, 'instanceId'>,
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  // Capture the session at dispatch: an in-flight 401 still revokes access
  // during a transient disconnect, but must not lock a subsequent session.
  const observer = conn === getActiveConnection() ? onUnauthorized : undefined
  const cleanBase = conn.baseUrl.trim().replace(/\/+$/, '')
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  const proxyMode = resolveProxyMode(conn.useProxy)
  let url: string
  if (proxyMode === 'proxy') {
    // Same-origin proxy: the browser sends /corec-proxy<path>
    // with X-CoreC-Target header; server.mjs forwards to the real backend,
    // avoiding direct browser-to-backend connections (CSP: see index.html,
    // currently connect-src *).
    url = `/corec-proxy${cleanPath}`
  } else {
    // Direct connection (static-host fallback): fetch baseUrl + path directly.
    url = `${cleanBase}${cleanPath}`
  }

  const headers = new Headers(options.headers || {})
  if (proxyMode === 'proxy') {
    headers.set('X-CoreC-Target', cleanBase)
  }
  if (conn.secret) {
    headers.set('Authorization', `Bearer ${conn.secret}`)
  }
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json')
  }

  // If the caller already provided a signal, respect it. Otherwise create
  // an auto-timeout signal so a hung server can't pile up in-flight requests.
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  const signal =
    options.signal ??
    (() => {
      const ctrl = new AbortController()
      timeoutId = setTimeout(() => ctrl.abort(), timeoutMs)
      return ctrl.signal
    })()

  try {
    const { onHeaders, ...request } = options
    const res = await fetch(url, {
      ...request,
      headers,
      signal,
    })

    if (!res.ok) {
      if ((res.status === 401 || res.status === 403) && observer === onUnauthorized) {
        observer?.()
      }
      const errorText = await res.text().catch(() => '')
      throw new ApiError(
        res.status,
        `API request failed: ${res.status} ${res.statusText}`,
        errorText,
      )
    }

    onHeaders?.(res.headers)
    if (res.status === 204) {
      return undefined as unknown as T
    }

    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      return res.json()
    }

    return (await res.text()) as unknown as T
  } catch (err: unknown) {
    // AbortError from our timeout → translate to a clearer message.
    if (err instanceof Error && err.name === 'AbortError' && timeoutId) {
      throw new ApiError(408, `Request timed out after ${timeoutMs}ms: ${path}`)
    }
    throw err
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}
