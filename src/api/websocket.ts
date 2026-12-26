import {
  type ActiveConnection,
  getActiveConnection,
  getConnectionGeneration,
} from '@/api/activeConnection'
import { resolveProxyMode } from '@/api/proxyMode'

import type { WSStatus } from '@/types/models'

export type { WSStatus }

export class CoreCWebSocket<T = unknown> {
  private path: string
  private params: Record<string, string>
  private ws: WebSocket | null = null
  private onMessageCallback: (data: T) => void
  private onStatusCallback?: (status: WSStatus) => void
  /**
   * Report shed frames at most once per second by default. Consumers
   * that batch their own updates can count each drop immediately.
   */
  private onDropCallback?: (dropped: number) => void
  private readonly dropReporting: 'throttled' | 'immediate'
  private isDestroyed = false
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null
  private retryCount = 0
  private baseDelay = 1000
  private maxDelay = 30000
  /** Number of automatic retries after the initial attempt. */
  private maxRetries = 10
  private target: ActiveConnection | null = null
  /**
   * Max messages per second before dropping. High-frequency streams like
   * /tags/stream can flood the event loop; this cap protects consumers from
   * render thrashing. Messages above this rate are dropped (not queued).
   */
  private maxMsgPerSec = 500
  /**
   * Fixed-size ring buffer for the sliding-window rate limiter. Capacity is
   * the next power of two ≥ maxMsgPerSec, so we can use bitwise AND (& mask)
   * instead of modulo (%) for wrap-around — no allocations after init, no
   * array growth, no compaction. O(1) per message.
   */
  private static readonly RING_CAPACITY = 512
  private static readonly RING_MASK = 511 // RING_CAPACITY - 1
  private ringBuf: number[] = new Array(CoreCWebSocket.RING_CAPACITY)
  private ringHead = 0
  private ringCount = 0
  private droppedSinceReport = 0
  /** Timestamp of the last onDrop report (throttles reports to ≥1/s). */
  private lastDropReportAt = 0

  constructor(
    path: string,
    params: Record<string, string> = {},
    onMessage: (data: T) => void,
    onStatus?: (status: WSStatus) => void,
    onDrop?: (dropped: number) => void,
    dropReporting: 'throttled' | 'immediate' = 'throttled',
  ) {
    this.dropReporting = dropReporting
    this.path = path.startsWith('/') ? path : `/${path}`
    this.params = params
    this.onMessageCallback = onMessage
    this.onStatusCallback = onStatus
    this.onDropCallback = onDrop
    this.connect()
  }

  private changedTarget(conn: ActiveConnection | null) {
    const target = this.target
    return (
      target &&
      conn &&
      (target.instanceId !== conn.instanceId ||
        target.baseUrl !== conn.baseUrl ||
        target.secret !== conn.secret ||
        target.useProxy !== conn.useProxy)
    )
  }

  private connect() {
    if (this.isDestroyed) return

    this.reconnectTimeout = null
    const conn = getActiveConnection()
    if (this.changedTarget(conn)) {
      this.onStatusCallback?.('rejected')
      return
    }
    const baseUrl = conn?.baseUrl.trim().replace(/\/+$/, '') ?? ''
    const secret = conn?.secret ?? ''

    // If baseUrl isn't available yet (e.g., during startup revalidation),
    // schedule a short retry instead of silently no-oping forever.
    if (!baseUrl) {
      this.reconnectTimeout = setTimeout(() => this.connect(), 500)
      return
    }

    this.target = conn
    const generation = getConnectionGeneration()
    this.onStatusCallback?.('connecting')

    try {
      // Convert http/https to ws/wss
      const wsBase = baseUrl.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://')
      const targetUrl = new URL(`${wsBase}${this.path}`)

      const proxyMode = resolveProxyMode(conn?.useProxy)
      let wsUrl: URL
      if (proxyMode === 'proxy') {
        // Same-origin WS proxy: the browser connects to
        // ws://<same-origin>/corec-ws?target=<backend> (the bearer token
        // travels in the Sec-WebSocket-Protocol header, which server.mjs
        // forwards); server.mjs proxies the upgrade to the real backend.
        wsUrl = new URL(`/corec-ws`, window.location.origin)
        wsUrl.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
        wsUrl.searchParams.set('target', targetUrl.toString())
      } else {
        // Direct WS connection (static-host fallback):
        // connect to the backend WebSocket directly.
        wsUrl = targetUrl
      }

      Object.entries(this.params).forEach(([key, val]) => {
        if (val !== undefined && val !== null) {
          wsUrl.searchParams.set(key, val)
        }
      })

      // Browsers cannot set Authorization headers on WebSocket upgrades.
      // Offer the bearer token as a subprotocol so it never lands in the
      // URL query (access logs / Referer). server.mjs forwards the header
      // to the backend; the backend also still accepts the legacy
      // `?token=` for older clients.
      const protocols: string[] = ['corec.v1']
      if (secret) {
        protocols.push(`token.${encodeURIComponent(secret)}`)
      }

      const socket = new WebSocket(wsUrl.toString(), protocols)
      this.ws = socket
      const current = () => {
        if (this.ws !== socket) return false
        if (generation === getConnectionGeneration()) return true
        // A revalidated target needs a fresh handshake before more frames.
        socket.close()
        return false
      }

      socket.onopen = () => {
        if (!current()) return
        this.retryCount = 0
        this.onStatusCallback?.('open')
      }

      socket.onmessage = (event) => {
        if (!current()) return
        // Real backpressure: sliding-window rate limiter using a fixed-size
        // ring buffer. If the message arrival rate exceeds maxMsgPerSec,
        // drop this message to protect the event loop from render thrashing
        // on high-frequency streams (e.g. /tags/stream on a large plant).
        // The ring buffer is O(1) per message with zero allocations after
        // initialization — no array growth, no slice/compaction.
        const now = Date.now()
        while (this.ringCount > 0 && now - this.ringBuf[this.ringHead] > 1000) {
          this.ringHead = (this.ringHead + 1) & CoreCWebSocket.RING_MASK
          this.ringCount--
        }
        if (this.ringCount >= this.maxMsgPerSec) {
          if (this.dropReporting === 'immediate') {
            this.onDropCallback?.(1)
            return
          }
          this.droppedSinceReport++
          if (now - this.lastDropReportAt >= 1000) {
            this.onDropCallback?.(this.droppedSinceReport)
            this.droppedSinceReport = 0
            this.lastDropReportAt = now
          }
          return // drop this message
        }
        const tail = (this.ringHead + this.ringCount) & CoreCWebSocket.RING_MASK
        this.ringBuf[tail] = now
        this.ringCount++
        let parsed: T
        try {
          parsed = JSON.parse(String(event.data))
        } catch {
          parsed = event.data as T
        }
        this.onMessageCallback(parsed)
      }

      socket.onerror = () => {
        if (current()) this.onStatusCallback?.('error')
      }

      socket.onclose = () => {
        if (this.ws !== socket) return
        this.ws = null
        this.onStatusCallback?.('closed')
        this.scheduleReconnect()
      }
    } catch {
      this.onStatusCallback?.('error')
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect() {
    if (this.isDestroyed) return

    // Browser close codes do not establish a cause. 'rejected' means only
    // that no further automatic attempt will run for this subscription.
    if (this.changedTarget(getActiveConnection()) || this.retryCount >= this.maxRetries) {
      this.onStatusCallback?.('rejected')
      return
    }

    // Exponential backoff with ±20% jitter
    const delay = Math.min(this.baseDelay * 1.5 ** this.retryCount, this.maxDelay)
    const jitter = delay * (0.8 + Math.random() * 0.4)
    this.retryCount++

    this.reconnectTimeout = setTimeout(() => {
      this.connect()
    }, jitter)
  }

  /**
   * Controlled manual reconnect after automatic retries stop.
   *
   * Backoff discipline: the retry ladder is reset (retryCount = 0), so the
   * next failure sequence starts from baseDelay exactly like a fresh
   * subscription — a manual retry never inherits the exhausted counter.
   * No-op when destroyed, or when a socket is already open/connecting.
   */
  public reconnect(): void {
    if (this.isDestroyed) return
    // Cancel a pending automatic retry — the operator asked to retry NOW.
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout)
      this.reconnectTimeout = null
    }
    if (this.ws) {
      const state = this.ws.readyState
      if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) return
      // A dead (closed/closing) socket lingers — detach its handlers so
      // queued events can't fire into the new connection cycle.
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onerror = null
      this.ws.onclose = null
      this.ws = null
    }
    this.retryCount = 0
    this.connect()
  }

  public destroy() {
    this.isDestroyed = true
    if (this.reconnectTimeout) clearTimeout(this.reconnectTimeout)
    if (this.ws) {
      // Null all handlers so queued events can't fire after destroy.
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onerror = null
      this.ws.onclose = null
      this.ws.close()
      this.ws = null
    }
  }
}
