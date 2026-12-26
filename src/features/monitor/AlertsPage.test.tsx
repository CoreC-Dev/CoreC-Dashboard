// @vitest-environment jsdom
// AlertsPage — the page renders the GLOBAL alert feed and owns no
// /logs subscription. These tests pin the invariants: the page
// mounts ZERO WebSockets (the instance-level provider owns the only one),
// renders the shared store's events, honors filters, and writes the sound /
// notification preference toggles through the store's legacy-persisted keys.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlertsPage } from '@/features/monitor/AlertsPage'
import i18n from '@/i18n'
import { alertId, useAlertStore } from '@/stores/alertStore'
import type { Alert, LogEvent } from '@/types/models'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The WebSocket class must never be instantiated by the page — recording
// instances makes the "no duplicate subscription" assertion possible.
const socketInstances: unknown[] = []
vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    constructor() {
      socketInstances.push(this)
    }
    destroy = vi.fn()
  },
}))

vi.mock('@/api/endpoints', () => ({
  getDeadLetters: vi.fn().mockResolvedValue({ failed_writes: [] }),
  getRules: vi.fn().mockResolvedValue({ rules: [] }),
}))

const evt = (level: number, payload: string): LogEvent => ({
  level,
  type: level >= 8 ? 'ERROR' : 'WARN',
  payload,
  timestamp: '2026-01-01T12:00:00Z',
})

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <AlertsPage />
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  localStorage.clear()
  socketInstances.length = 0
  useAlertStore.getState().resetTransient()
  useAlertStore.setState({
    events: [],
    unreadErrorCount: 2,
    deadLetterCount: 0,
    viewing: false,
    soundEnabled: false,
    notificationsEnabled: false,
  })
})

afterEach(() => {
  cleanup()
})

describe('AlertsPage — active registry', () => {
  const at = '2026-02-01T00:00:00Z'
  const alert: Alert = {
    first_fired: at,
    last_fired: at,
    rule: 'high',
    driver: 'plc1',
    tag: 'temp',
    key: 'high|plc1|temp',
    count: 1,
    acked: false,
    quality: 0,
  }

  it('only presents a verified empty snapshot as empty and distinguishes live from snapshot', () => {
    const retry = vi.fn()
    useAlertStore.setState({ refreshAlerts: retry })
    renderPage()
    expect(screen.getByText(/Waiting for the instance connection/)).toBeTruthy()
    for (const snapshotStatus of [
      'loading',
      'unsupported',
      'error',
      'stale',
      'forbidden',
    ] as const) {
      act(() => useAlertStore.setState({ snapshotStatus }))
      expect(screen.queryByText(/No active rule alerts/)).toBeNull()
      expect(screen.queryByText('Unacknowledged: 0')).toBeNull()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Retry alert snapshot' }))
    expect(retry).toHaveBeenCalledOnce()
    act(() => useAlertStore.getState().setRuleAlerts([]))
    expect(screen.getByText('No active rule alerts in the last snapshot.')).toBeTruthy()
    act(() => useAlertStore.setState({ streamOpen: true }))
    expect(screen.getByText('No active rule alerts at present.')).toBeTruthy()
    expect(screen.queryByText(/quiet|healthy/i)).toBeNull()
  })

  it('shows partial events without a false total; verified totals include acked rows and errors stay on the affected row', () => {
    const acknowledge = vi.fn()
    useAlertStore.setState({ snapshotStatus: 'error', ruleAlerts: [alert], acknowledge })
    renderPage()
    expect(screen.getByText(/List may be incomplete/)).toBeTruthy()
    const button = screen.getByRole('button', { name: 'Acknowledge alert high on plc1/temp' })
    expect(button).toBeDisabled()
    act(() =>
      useAlertStore
        .getState()
        .setRuleAlerts([alert, { ...alert, driver: 'plc2', key: 'high|plc2|temp', acked: true }]),
    )
    expect(screen.getByText('Unacknowledged: 1').previousElementSibling?.textContent).toBe('2')
    expect(screen.getByText('plc2/temp')).toBeTruthy()
    fireEvent.click(button)
    expect(acknowledge).toHaveBeenCalledWith(alert)
    act(() => useAlertStore.setState({ acknowledgements: new Map([[alertId(alert), 'failed']]) }))
    expect(button).toHaveAccessibleDescription(/Acknowledgement not confirmed/)
    expect(screen.getByText(/Last verified snapshot:/)).toBeTruthy()
  })
})

describe('AlertsPage — subscription dedupe', () => {
  it('opens NO /logs socket of its own — the global provider owns the only one', () => {
    renderPage()
    expect(socketInstances).toHaveLength(0)
  })

  it('marks the unread backlog as seen while mounted, and stops counting new errors', () => {
    const { unmount } = renderPage()
    expect(useAlertStore.getState().viewing).toBe(true)
    expect(useAlertStore.getState().unreadErrorCount).toBe(0)

    // An error event flushed by the global provider while the page is open
    // feeds the page but must NOT re-arm the sidebar badge.
    act(() => useAlertStore.getState().pushEvents([evt(8, 'while-viewing')]))
    expect(useAlertStore.getState().unreadErrorCount).toBe(0)
    expect(useAlertStore.getState().events[0]?.payload).toBe('while-viewing')

    unmount()
    expect(useAlertStore.getState().viewing).toBe(false)
  })
})

describe('AlertsPage — shared feed rendering', () => {
  it('renders the store-provided warn/error events', () => {
    useAlertStore.setState({
      events: [evt(8, 'driver plc-03 connection reset'), evt(4, 'queue backpressure')],
    })
    renderPage()

    expect(screen.getByText(/driver plc-03 connection reset/)).toBeTruthy()
    expect(screen.getByText(/queue backpressure/)).toBeTruthy()
  })

  it('narrows the visible rows with the free-text filter on top of the shared feed', async () => {
    useAlertStore.setState({
      events: [evt(8, 'fatal write failure'), evt(4, 'queue backpressure')],
    })
    renderPage()

    expect(screen.getByText(/fatal write failure/)).toBeTruthy()
    expect(screen.getByText(/queue backpressure/)).toBeTruthy()

    const input = screen.getByPlaceholderText('Filter by content…')
    fireEvent.change(input, { target: { value: 'fatal' } })
    await waitFor(() => {
      expect(screen.queryByText(/queue backpressure/)).toBeNull()
    })
    expect(screen.getByText(/fatal write failure/)).toBeTruthy()
  })

  it('renders the event age relatively and dims old feed entries', () => {
    // Freeze the clock so the event timestamp and the expected hover title
    // derive from the same instant (avoids second-boundary flake).
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-15T08:00:00Z'))
    try {
      const old = {
        ...evt(8, 'ancient failure'),
        timestamp: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      }
      useAlertStore.setState({ events: [old] })
      renderPage()

      const stamp = screen.getByText('2h ago')
      // Hover carries the full date-time; the aged entry is visually muted.
      expect(stamp.getAttribute('title')).toBe(
        new Date(Date.now() - 2 * 3_600_000).toLocaleString(),
      )
      expect(stamp.className).toContain('opacity-40')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('AlertsPage — error-stream KPI honesty', () => {
  it('labels the big number as the bounded feed watermark, not a lifetime total', () => {
    useAlertStore.setState({
      events: [evt(8, 'first failure'), evt(4, 'second warning'), evt(8, 'third failure')],
    })
    renderPage()

    // 3 events held in the 50-slot feed — the caption must scope the
    // number to the buffer, not let it read as "3 errors ever" or a rate.
    expect(screen.getByText('3 of the last 50 events')).toBeTruthy()
  })
})

describe('AlertsPage — preference toggles (kept here, honored globally)', () => {
  it('sound toggle flips the shared preference and persists the legacy key', () => {
    renderPage()
    const button = screen.getByRole('button', { name: 'Sound Off' })

    fireEvent.click(button)
    expect(useAlertStore.getState().soundEnabled).toBe(true)
    expect(localStorage.getItem('corec_alert_sound')).toBe('1')
    expect(screen.getByRole('button', { name: 'Sound On' })).toBeTruthy()
  })

  it('notification toggle flips the shared preference and persists the legacy key', () => {
    renderPage()
    const button = screen.getByRole('button', { name: 'Notifications Off' })

    fireEvent.click(button)
    // The store action is async (permission request); the pref flip is sync.
    expect(useAlertStore.getState().notificationsEnabled).toBe(true)
    expect(localStorage.getItem('corec_alert_notification')).toBe('1')
    expect(screen.getByRole('button', { name: 'Notifications On' })).toBeTruthy()
  })
})

describe('AlertsPage — notification permission honesty', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the blocked state, not "on", when the browser has denied notifications', () => {
    vi.stubGlobal('Notification', {
      permission: 'denied',
      requestPermission: vi.fn(),
    } as unknown as typeof Notification)
    useAlertStore.setState({ notificationsEnabled: true })

    renderPage()

    // The toggle must show the blocked state when the browser denies
    // notifications.
    const button = screen.getByRole('button', {
      name: /Notifications blocked by the browser/,
    })
    expect(button.getAttribute('aria-pressed')).toBe('true') // pref still on
    expect(button.getAttribute('title')).toBe(
      'Notifications blocked by the browser — allow them in site settings, then re-enable',
    )
    expect(screen.queryByRole('button', { name: 'Notifications On' })).toBeNull()
  })

  it('still shows the plain on state when permission is granted', () => {
    vi.stubGlobal('Notification', {
      permission: 'granted',
      requestPermission: vi.fn(),
    } as unknown as typeof Notification)
    useAlertStore.setState({ notificationsEnabled: true })

    renderPage()

    expect(screen.getByRole('button', { name: 'Notifications On' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /blocked by the browser/ })).toBeNull()
  })
})
