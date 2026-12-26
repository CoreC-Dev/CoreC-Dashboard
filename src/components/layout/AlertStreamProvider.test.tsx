// @vitest-environment jsdom
// AlertStreamProvider — the instance-level /logs + /alerts/stream
// subscriptions.
// The WebSocket class is mocked with a controllable stub; the REAL provider
// is under test: one /logs socket + one /alerts/stream socket on mount,
// events → alertStore (bounded feed + rule alerts + unread badge count),
// per-pref sound/notification on error events, status wiring into
// wsStatusStore, and full cleanup on unmount.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { AlertStreamProvider } from '@/components/layout/AlertStreamProvider'
import i18n from '@/i18n'
import { useAlertStore } from '@/stores/alertStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { useWsStatusStore } from '@/stores/wsStatusStore'
import type { Alert, AlertEvent, LogEvent } from '@/types/models'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Both streams flow through the same mock: /logs LogEvents and
 * /alerts/stream AlertEvents — typed unknown at the recorder. */
type WsMessageHandler = (data: unknown) => void
type WsStatusHandler = (status: string) => void
type WsDropHandler = (dropped: number) => void

interface MockSocket {
  path: string
  onMessage: WsMessageHandler
  onStatus: WsStatusHandler
  onDrop: WsDropHandler
  reconnect: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
}

const sockets: MockSocket[] = []

vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    path: string
    onMessage: WsMessageHandler
    onStatus: WsStatusHandler
    onDrop: WsDropHandler
    reconnect = vi.fn()
    destroy = vi.fn()
    constructor(
      path: string,
      _params: Record<string, string>,
      onMessage: WsMessageHandler,
      onStatus?: WsStatusHandler,
      onDrop?: WsDropHandler,
    ) {
      this.path = path
      this.onMessage = onMessage
      this.onStatus = onStatus ?? (() => {})
      this.onDrop = onDrop ?? (() => {})
      sockets.push(this)
    }
  },
}))

const beep = vi.fn()
vi.mock('@/lib/alertAudio', () => ({
  playAlertBeep: (...args: unknown[]) => beep(...args),
  primeAlertAudio: vi.fn(),
}))

const alertState = () => useAlertStore.getState()

const evt = (level: number, payload: string): LogEvent => ({
  level,
  type: level >= 8 ? 'ERROR' : 'WARN',
  payload,
  timestamp: '2026-01-01T00:00:00Z',
})

function renderProvider(route = '/corec/inst-1/monitor/dashboard') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/corec/:id/*" element={<AlertStreamProvider />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const connection = {
  instanceId: 'inst-1',
  baseUrl: 'http://corec.test/',
  secret: 'mock-key',
  useProxy: 'direct' as const,
}
const request = vi.fn<typeof fetch>()
const empty = { alerts: [], active_count: 0, acked_count: 0, history: [] }

beforeEach(async () => {
  setActiveConnection(connection)
  vi.stubGlobal(
    'fetch',
    request.mockReset().mockImplementation(async () => Response.json(empty)),
  )
  await i18n.changeLanguage('en')
  sockets.length = 0
  beep.mockClear()
  useAlertStore.setState({
    events: [],
    unreadErrorCount: 0,
    deadLetterCount: 0,
    viewing: false,
    soundEnabled: false,
    notificationsEnabled: false,
  })
  useWsStatusStore.getState().reset()
})

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  useConnectionStore.getState().setConnected(false)
  vi.unstubAllGlobals()
  sockets.length = 0
})

describe('AlertStreamProvider — mount/unmount lifecycle', () => {
  it('opens one /logs and one /alerts/stream socket on mount (the only alert subscriptions in the app)', () => {
    renderProvider()
    expect(sockets).toHaveLength(2)
    expect(sockets.map((s) => s.path).sort()).toEqual(['/alerts/stream', '/logs'])
  })

  it('destroys both sockets and detaches from the status store on unmount', () => {
    const { unmount } = renderProvider()
    expect(Object.keys(useWsStatusStore.getState().streams)).toHaveLength(2)

    unmount()
    for (const sock of sockets) {
      expect(sock.destroy).toHaveBeenCalledTimes(1)
    }
    expect(Object.keys(useWsStatusStore.getState().streams)).toHaveLength(0)
  })

  it('registers its stream status so the connection banner covers /logs too', () => {
    renderProvider()
    act(() => sockets[0].onStatus('rejected'))
    const entry = Object.values(useWsStatusStore.getState().streams)[0]
    expect(entry?.status).toBe('rejected')
  })

  it('applies /alerts/stream lifecycle events to the rule-alert store', () => {
    renderProvider()
    const alertsSocket = sockets.find((s) => s.path === '/alerts/stream')
    if (!alertsSocket) {
      throw new Error('alerts stream socket not opened')
    }

    const fired: AlertEvent = {
      type: 'fired',
      at: '2026-01-01T00:00:00Z',
      alert: {
        key: 'hot|plc1|temp',
        rule: 'hot',
        driver: 'plc1',
        tag: 'temp',
        quality: 0,
        first_fired: '2026-01-01T00:00:00Z',
        last_fired: '2026-01-01T00:00:00Z',
        count: 1,
        acked: false,
      },
    }
    act(() => alertsSocket.onMessage(fired))
    expect(alertState().ruleAlerts).toHaveLength(1)
    expect(alertState().ruleAlerts[0].key).toBe('hot|plc1|temp')

    // Acked event flips the flag; cleared removes the alert.
    act(() =>
      alertsSocket.onMessage({
        type: 'acked',
        at: '2026-01-01T00:01:00Z',
        alert: { ...fired.alert, acked: true, acked_at: '2026-01-01T00:01:00Z' },
      }),
    )
    expect(alertState().ruleAlerts[0].acked).toBe(true)

    act(() =>
      alertsSocket.onMessage({ type: 'cleared', at: '2026-01-01T00:20:00Z', alert: fired.alert }),
    )
    expect(alertState().ruleAlerts).toHaveLength(0)
  })

  it('wires a reconnect handle for the banner rejected-retry button', () => {
    const { unmount } = renderProvider()
    act(() => sockets[0].onStatus('rejected'))
    act(() => useWsStatusStore.getState().retryRejectedStreams())
    expect(sockets[0].reconnect).toHaveBeenCalledTimes(1)
    unmount()
  })
})

describe('AlertStreamProvider — event flow into alertStore', () => {
  it('buffers level>=4 events into the store feed (rAF batch) and drops info/debug', async () => {
    renderProvider()

    act(() => {
      sockets[0].onMessage(evt(0, 'info'))
      sockets[0].onMessage(evt(-4, 'debug'))
      sockets[0].onMessage(evt(4, 'warn-1'))
      sockets[0].onMessage(evt(8, 'error-1'))
    })

    await waitFor(() => expect(alertState().events).toHaveLength(2))
    expect(alertState().events.map((e) => e.payload)).toEqual(['warn-1', 'error-1'])
  })

  it('increments the unread badge count for error events while the alerts page is closed', async () => {
    renderProvider()
    act(() => {
      sockets[0].onMessage(evt(8, 'boom'))
      sockets[0].onMessage(evt(8, 'bang'))
      sockets[0].onMessage(evt(4, 'meh'))
    })
    await waitFor(() => expect(alertState().unreadErrorCount).toBe(2))
  })

  it('does not increment unread while the alerts page is viewing', async () => {
    useAlertStore.setState({ viewing: true })
    renderProvider()
    act(() => sockets[0].onMessage(evt(8, 'boom')))
    await waitFor(() => expect(alertState().events).toHaveLength(1))
    expect(alertState().unreadErrorCount).toBe(0)
  })

  it('plays the beep and shows a browser notification per error event when enabled', async () => {
    const constructed: { title: string; body?: string }[] = []
    // Class-like stub: `new Notification(title, { body })` is observable,
    // and permission is pre-granted so the provider's guard passes.
    const NotificationStub = class {
      constructor(title: string, options: { body?: string }) {
        constructed.push({ title, body: options?.body })
      }
      static permission = 'granted' as const
      static requestPermission = vi.fn()
    }
    vi.stubGlobal('Notification', NotificationStub as unknown as typeof Notification)

    try {
      useAlertStore.setState({ soundEnabled: true, notificationsEnabled: true })
      renderProvider()
      act(() => {
        sockets[0].onMessage(evt(8, 'boom'))
        sockets[0].onMessage(evt(4, 'just-a-warning'))
      })

      await waitFor(() => expect(alertState().events).toHaveLength(2))
      expect(beep).toHaveBeenCalledTimes(1) // error only, not the warning
      expect(constructed).toHaveLength(1)
      expect(constructed[0]).toEqual({
        title: 'CoreC Alert',
        // The body carries the actual event payload so the operator
        // can triage from the toast without switching pages.
        body: 'ERROR: boom',
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('stays silent when both preferences are off', async () => {
    renderProvider()
    act(() => sockets[0].onMessage(evt(8, 'boom')))
    await waitFor(() => expect(alertState().events).toHaveLength(1))
    expect(beep).not.toHaveBeenCalled()
  })
})

const firedAt = '2026-02-01T00:00:00.123456789Z'
const row = (driver: string): Alert => ({
  key: `hot|${driver}|temperature`,
  rule: 'hot',
  driver,
  tag: 'temperature',
  quality: 0,
  first_fired: firedAt,
  last_fired: firedAt,
  count: 2,
  acked: false,
})
const snapshot = (...alerts: Alert[]) =>
  Response.json({
    alerts,
    history: [],
    active_count: alerts.length,
    acked_count: alerts.filter((a) => a.acked).length,
  })
const frame = (type: AlertEvent['type'], alert: Alert) => ({ type, alert, at: firedAt })

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  request.mockReturnValueOnce(promise)
  return resolve
}

describe('Active registry — REST and live updates', () => {
  it('waits for the matching instance, loads two pre-existing alerts without a socket handshake', async () => {
    setActiveConnection({ ...connection, instanceId: 'wrong' })
    request.mockResolvedValueOnce(snapshot(row('plc1'), row('plc2')))
    renderProvider()
    expect(request).not.toHaveBeenCalled()
    expect(sockets).toHaveLength(0)
    setActiveConnection(connection)
    await waitFor(() => expect(alertState().snapshotStatus).toBe('ready'))
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toBe('http://corec.test/alerts')
    expect(alertState().ruleAlerts.map((a) => a.driver)).toEqual(['plc1', 'plc2'])
    expect(alertState().streamOpen).toBe(false)
  })

  it('preserves dated rows during probe loss and revalidates on the next successful probe', async () => {
    request.mockResolvedValueOnce(snapshot(row('plc1')))
    renderProvider()
    await waitFor(() => expect(alertState().snapshotStatus).toBe('ready'))
    const at = alertState().snapshotAt
    act(() => {
      setActiveConnection(null)
      useConnectionStore.getState().setConnected(false)
    })
    expect(alertState().snapshotStatus).toBe('stale')
    expect(alertState().snapshotAt).toBe(at)
    expect(alertState().ruleAlerts[0].driver).toBe('plc1')
    expect(alertState().acknowledge).toBeNull()
    expect(sockets[1].destroy).toHaveBeenCalledOnce()
    request.mockImplementation(async (url) =>
      String(url).endsWith('/alerts')
        ? snapshot(row('plc2'))
        : Response.json({ count: 0, failed_writes: [] }),
    )
    act(() => {
      setActiveConnection(connection)
      useConnectionStore.getState().setConnected(true)
    })
    await waitFor(() => expect(alertState().ruleAlerts[0]?.driver).toBe('plc2'))
    expect(alertState().snapshotStatus).toBe('ready')
  })

  it('replays fires, acknowledgements and clears over the in-flight proxy response', async () => {
    setActiveConnection({ ...connection, useProxy: 'proxy' })
    const resolve = deferredResponse()
    renderProvider()
    const [path, init] = request.mock.calls[0]
    expect(path).toBe('/corec-proxy/alerts')
    expect(new Headers(init?.headers).get('X-CoreC-Target')).toBe('http://corec.test')
    const stream = sockets[1]
    stream.onMessage(frame('cleared', row('cleared')))
    stream.onMessage(frame('acked', { ...row('active'), acked: true }))
    stream.onMessage(
      frame('fired', { ...row('new'), count: 0, last_fired: '0001-01-01T00:00:00Z' }),
    )
    resolve(snapshot(row('cleared'), { ...row('active'), count: 7 }))
    await waitFor(() => expect(alertState().snapshotStatus).toBe('ready'))
    expect(alertState().ruleAlerts).toMatchObject([
      { driver: 'active', acked: true, count: 7 },
      { driver: 'new', count: 1 },
    ])
  })

  it('rejects late snapshots on open, recovers after reconnect and fences a replaced session', async () => {
    const first = deferredResponse()
    request.mockResolvedValueOnce(snapshot(row('curr')))
    renderProvider()
    const stream = sockets[1]
    stream.onStatus('open')
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await waitFor(() => expect(alertState().snapshotStatus).toBe('ready'))
    await act(async () => first(snapshot(row('old'))))
    expect(alertState().ruleAlerts[0].driver).toBe('curr')
    stream.onStatus('closed')
    expect(alertState().snapshotStatus).toBe('stale')
    request.mockResolvedValueOnce(snapshot(row('missed')))
    stream.onStatus('open')
    await waitFor(() => expect(alertState().ruleAlerts[0].driver).toBe('missed'))
    const late = deferredResponse()
    alertState().refreshAlerts?.()
    setActiveConnection({ ...connection, secret: 'changed' })
    stream.onMessage(frame('cleared', row('missed')))
    await act(async () => late(snapshot(row('old'))))
    expect(alertState().ruleAlerts[0].driver).toBe('missed')
    await alertState().acknowledge?.(row('missed'))
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('keeps failed snapshots unverified, handles unsupported, malformed and forbidden replies', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 501 }))
    renderProvider()
    await waitFor(() => expect(alertState().snapshotStatus).toBe('unsupported'))
    sockets[1].onMessage(frame('fired', row('partial')))
    expect(alertState().snapshotAt).toBeNull()
    request.mockResolvedValueOnce(Response.json({ ...empty, active_count: 1 }))
    await alertState().refreshAlerts?.()
    expect(alertState().snapshotStatus).toBe('error')
    expect(alertState().ruleAlerts).toHaveLength(1)
    request.mockResolvedValueOnce(snapshot(row('ok')))
    await alertState().refreshAlerts?.()
    const at = alertState().snapshotAt
    expect(at).not.toBeNull()
    request.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await alertState().refreshAlerts?.()
    expect(alertState().snapshotAt).toBe(at)
    expect(alertState().ruleAlerts[0].driver).toBe('ok')
    request.mockResolvedValueOnce(new Response(null, { status: 403 }))
    await alertState().refreshAlerts?.()
    expect(alertState().snapshotStatus).toBe('forbidden')
    expect(alertState().ruleAlerts).toHaveLength(0)
    expect(alertState().snapshotAt).toBeNull()
  })

  it('accepts only an actual ack receipt, never applies it to a new incarnation or resurrects a clear', async () => {
    const old = row('plc1')
    request.mockResolvedValueOnce(snapshot(old))
    renderProvider()
    await waitFor(() => expect(alertState().snapshotStatus).toBe('ready'))
    request.mockResolvedValueOnce(Response.json({ success: false }))
    await alertState().acknowledge?.(old)
    expect([...alertState().acknowledgements.values()]).toEqual(['failed'])
    expect(alertState().ruleAlerts[0].acked).toBe(false)
    const resolve = deferredResponse()
    const ack = alertState().acknowledge?.(old)
    await alertState().acknowledge?.(old)
    expect(request).toHaveBeenCalledTimes(3)
    expect(request.mock.calls[2][0]).toBe('http://corec.test/alerts/ack')
    expect(request.mock.calls[2][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ key: old.key }),
    })
    const fresh = { ...old, first_fired: '2026-02-01T00:00:00.123456790Z' }
    sockets[1].onMessage(frame('cleared', old))
    sockets[1].onMessage(frame('fired', fresh))
    resolve(new Response(null, { status: 204 }))
    await ack
    expect(alertState().ruleAlerts).toEqual([fresh])
    const reply = deferredResponse()
    const refresh = alertState().refreshAlerts?.()
    request.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await alertState().acknowledge?.(fresh)
    reply(snapshot(fresh))
    await refresh
    expect(alertState().ruleAlerts).toMatchObject([{ acked: true }])
    sockets[1].onMessage(frame('cleared', fresh))
    sockets[1].onMessage(frame('acked', { ...fresh, acked: true }))
    expect(alertState().ruleAlerts).toEqual([])
  })

  it('times out hung snapshots and resyncs after a lost frame without waiting for a new alert', async () => {
    vi.useFakeTimers()
    try {
      const late = deferredResponse()
      renderProvider()
      await vi.advanceTimersByTimeAsync(12000)
      expect(alertState().snapshotStatus).toBe('error')
      request.mockResolvedValueOnce(snapshot(row('polled')))
      await vi.advanceTimersByTimeAsync(3000)
      expect(alertState().ruleAlerts[0].driver).toBe('polled')
      sockets[1].onDrop(4)
      expect(alertState().snapshotStatus).toBe('stale')
      await vi.advanceTimersByTimeAsync(500)
      expect(alertState().snapshotStatus).toBe('ready')
      await act(async () => late(snapshot(row('old'))))
      expect(alertState().ruleAlerts).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('AlertStreamProvider — instance hygiene', () => {
  it('clears transient alert data and resubscribes when the instance id changes in place', async () => {
    // A MemoryRouter does NOT rebuild its history on rerender, so an
    // in-place instance switch is simulated the real way: navigate the
    // SAME router via a Link. The provider stays mounted (same route
    // element) while :id flips — its [id]-keyed effects must react.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/corec/inst-1/monitor/dashboard']}>
          <Link to="/corec/inst-2/monitor/dashboard">switch</Link>
          <Routes>
            <Route path="/corec/:id/monitor/dashboard" element={<AlertStreamProvider />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(sockets).toHaveLength(2)

    useAlertStore.setState({ unreadErrorCount: 5, deadLetterCount: 3 })

    setActiveConnection({ ...connection, instanceId: 'inst-2' })
    fireEvent.click(screen.getByText('switch'))

    // The previous instance's counts must not leak into the new one.
    await waitFor(() => expect(alertState().unreadErrorCount).toBe(0))
    expect(alertState().deadLetterCount).toBe(0)
    // Both sockets were recreated for the new instance id.
    expect(sockets).toHaveLength(4)
    for (const sock of sockets.slice(0, 2)) {
      expect(sock.destroy).toHaveBeenCalledTimes(1)
    }
  })
})
