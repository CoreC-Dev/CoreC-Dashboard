// @vitest-environment jsdom
// DashboardPage — dead-letter card honesty, stale-snapshot banner,
// online-ratio coloring. The endpoint layer is
// mocked; the REAL react-query hooks run inside a real QueryClient so
// polling/error semantics are exercised. i18n forced to English.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { ApiError } from '@/api/client'
import { DashboardPage } from '@/features/monitor/DashboardPage'
import i18n from '@/i18n'
import * as utils from '@/lib/utils'
import { useAlertStore } from '@/stores/alertStore'
import { useConnectionStore } from '@/stores/connectionStore'
import type { AiTaskRequest } from '@/types/aiTask'
import type { DeadLetterEntry, DriverStatus, EngineStats, TransportStatus } from '@/types/models'
import type { Delivery } from '@/types/transport'

vi.mock('@/components/ai/AiTaskPanel', () => ({
  AiTaskPanel: ({ request }: { request: AiTaskRequest }) => (
    <div>{`${request.kind}:${request.target.kind}:${request.target.name}:${request.instanceId}`}</div>
  ),
}))

// The dashboard mounts TrafficChart/MemoryChart, whose useCoreCWebSocket
// would open real sockets — a stub class keeps the page inert in jsdom.
vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    destroy = vi.fn()
  },
}))

vi.mock('@/api/endpoints', () => ({
  getStats: vi.fn(),
  getHealthzReady: vi.fn(),
  getDrivers: vi.fn(),
  getTransports: vi.fn(),
  getDeadLetters: vi.fn(),
}))

import * as api from '@/api/endpoints'

// Shared-tree CI runs up to a dozen jsdom workers at once; the multi-step
// dialog/page interactions here can outlive vitest's 5s default testTimeout
// even while every wait is already patience-tuned via asyncUtilTimeout.
vi.setConfig({ testTimeout: 15_000 })

const STATS: EngineStats = {
  status: 'running',
  uptime: 60 * 1e9,
  drivers: 2,
  transports: 1,
  rules: 0,
  total_read: 1234,
  total_publish: 100,
  total_errors: 0,
  total_dropped: 0,
  points_per_sec: 12.4,
}

const driver = (state: number, name = 'plc1'): DriverStatus => ({
  name,
  type: 'modbus',
  state,
  last_read: '',
  last_error: '',
  tag_count: 1,
  read_count: 10,
  error_count: 0,
  reconnect_count: 0,
})

const transport = (state: number, name = 'mqtt1'): TransportStatus => ({
  name,
  type: 'mqtt',
  state,
  published: 5,
  failed: 0,
  received: 0,
  last_publish: '',
  queue_size: 0,
  dropped_commands: 0,
})

const DEAD_LETTER: DeadLetterEntry = {
  command: { driver: 'plc1', device: 'meter-01', tag: 'pump', value: true, type: 'bool' },
  error: 'driver disconnected',
  failed_at: '2026-01-01T00:00:00Z',
  attempts: 3,
}

function renderPage() {
  const qc: QueryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const utils = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/corec/inst1/monitor/dashboard']}>
        <Routes>
          <Route path="/corec/:id/monitor/dashboard" element={<DashboardPage />} />
          <Route path="/corec/:id/monitor/alerts" element={<div>alerts page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { qc, ...utils }
}

beforeAll(async () => {
  // jsdom ships no window.matchMedia — CountUpNumber probes prefers-reduced-motion.
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }))
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.clearAllMocks()
  useAlertStore.setState({ events: [], unreadErrorCount: 0, deadLetterCount: 0, viewing: false })
  // useConnectedQuery gates every hook on connectionStore.isConnected —
  // without this the queries never fire and the page renders empty data.
  useConnectionStore.getState().setConnected(true)
  vi.mocked(api.getHealthzReady).mockResolvedValue({ ready: true })
  vi.mocked(api.getStats).mockResolvedValue(STATS)
  vi.mocked(api.getDrivers).mockResolvedValue({
    drivers: [driver(2, 'plc1'), driver(2, 'plc2')],
  })
  vi.mocked(api.getTransports).mockResolvedValue({
    transports: [transport(2)],
  })
  vi.mocked(api.getDeadLetters).mockResolvedValue({ failed_writes: [], count: 0 })
})

// vitest runs without globals:true — @testing-library/react's auto-cleanup
// never registers; clean the DOM explicitly between tests.
afterEach(() => {
  cleanup()
})

describe('DashboardPage — route delivery', () => {
  const delivery: Delivery = {
    since: '2026-01-01T00:00:00Z',
    fallback: 'http1',
    enqueued: 31,
    primary: 20,
    fallback_attempted: 11,
    fallback_delivered: 6,
    buffered: 4,
    replayed: 42,
    dropped: 1,
    events: [
      { at: '2026-01-01T01:00:00Z', kind: 'primary_failed', points: 11 },
      { at: '2026-01-01T01:00:01Z', kind: 'fallback_delivered', points: 6 },
      { at: '2026-01-01T01:00:02Z', kind: 'primary_recovered', points: 1 },
    ],
  }

  it('shows route counts and ordered events, then refreshes from stats without adding them together', async () => {
    vi.mocked(api.getTransports).mockResolvedValue({
      transports: [{ ...transport(2), delivery }, transport(2, 'http1')],
    })
    const { qc } = renderPage()
    expect(await screen.findByText('Backup: http1')).toBeTruthy()
    expect(screen.getAllByText('No delivery data reported for this route.')).toHaveLength(1)
    expect(Array.from(document.querySelectorAll('dd'), (el) => el.textContent)).toEqual([
      '31',
      '20',
      '11',
      '6',
      '4',
      '42',
      '1',
    ])
    const summary = screen.getByText(/Recent events/)
    fireEvent.click(summary)
    const events = Array.from(document.querySelectorAll('ol li'))
    expect(events.map((el) => el.querySelector('time')?.dateTime)).toEqual(
      delivery.events?.map((event) => event.at),
    )
    expect(events[0].textContent).toContain('Primary failed')
    expect(events[1].textContent).toContain('Backup delivered')
    expect(events[2].textContent).toContain('1 point')
    vi.mocked(api.getStats).mockResolvedValue({
      ...STATS,
      transport_stats: {
        mqtt1: { ...transport(3), delivery: { ...delivery, dropped: 9 } },
      },
    })
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['stats'] })
    })
    await waitFor(() =>
      expect(screen.getByText('Final drops').nextElementSibling?.textContent).toBe('9'),
    )
    expect(summary.closest('details')?.open).toBe(true)
    expect(screen.getByText('Error')).toBeTruthy()
  })

  it('updates only the rate without reformatting drivers or mounted, collapsed histories', async () => {
    const sample = (rate: number): EngineStats => ({
      ...STATS,
      points_per_sec: rate,
      transport_stats: {
        mqtt1: {
          ...transport(2),
          delivery: { ...delivery, events: delivery.events?.map((event) => ({ ...event })) },
        },
        unlisted: transport(2, 'unlisted'),
      },
    })
    vi.mocked(api.getStats).mockResolvedValue(sample(12.4))
    vi.mocked(api.getDrivers).mockResolvedValue({
      drivers: [{ ...driver(2), read_count: 2345 }],
    })
    const dates = vi.spyOn(Date.prototype, 'toLocaleString')
    const numbers = vi.spyOn(utils, 'formatNumber')
    try {
      const { qc } = renderPage()
      const summary = await screen.findByText(/Recent events/)
      const details = summary.closest('details')
      expect(details?.firstElementChild).toBe(summary)
      expect(details?.open).toBe(false)
      expect(details?.querySelectorAll('ol li')).toHaveLength(3)
      expect(screen.queryByText('unlisted')).toBeNull()
      expect(numbers).toHaveBeenCalledWith(2345)
      expect(dates.mock.contexts).toContainEqual(new Date(delivery.since))
      numbers.mockClear()
      dates.mockClear()
      summary.focus()
      vi.mocked(api.getStats).mockResolvedValue(sample(51.6))
      await act(async () => {
        await qc.invalidateQueries({ queryKey: ['stats'] })
      })
      expect(await screen.findByText('51.6')).toBeTruthy()
      expect(numbers).not.toHaveBeenCalledWith(2345)
      for (const time of document.querySelectorAll<HTMLTimeElement>('fieldset time')) {
        expect(dates.mock.contexts).not.toContainEqual(new Date(time.dateTime))
      }
      expect(summary).toHaveFocus()
      expect(details?.open).toBe(false)
      expect(details).toHaveTextContent('Primary failed')
      expect(api.getDrivers).toHaveBeenCalledOnce()
      expect(api.getTransports).toHaveBeenCalledOnce()
    } finally {
      dates.mockRestore()
      numbers.mockRestore()
    }
  })

  it('keeps open history attached to its route as refresh changes order, data and locale', async () => {
    const route = { ...transport(2), delivery }
    const other = transport(2, 'http1')
    vi.mocked(api.getTransports).mockResolvedValue({ transports: [route, other] })
    renderPage()
    const summary = await screen.findByText(/Recent events/)
    fireEvent.click(summary)
    const details = summary.closest('details')
    const at = '2026-02-03T22:10:21+08:00'
    vi.mocked(api.getTransports).mockResolvedValue({
      transports: [
        other,
        {
          ...route,
          published: 3456,
          delivery: { ...delivery, events: [{ at, kind: 'buffered', points: 77 }] },
        },
      ],
    })
    vi.mocked(api.getDrivers).mockResolvedValue({
      drivers: [{ ...driver(3), read_count: 4567, error_count: 2 }],
    })
    const refresh = screen.getByRole('button', { name: 'Refresh' })
    fireEvent.click(refresh)
    expect(await screen.findByText('Published: 3,456')).toBeTruthy()
    expect(await screen.findByText('4,567')).toBeTruthy()
    expect(screen.getByText('E:2')).toBeTruthy()
    expect(screen.getByText('All offline')).toBeTruthy()
    expect(screen.queryByText('plc2')).toBeNull()
    await waitFor(() => expect(refresh).toBeEnabled())
    expect(details?.open).toBe(true)
    expect(details).toHaveTextContent('77 points')
    expect(details).not.toHaveTextContent('Primary failed')
    const time = details?.querySelector('time')
    expect(time).toHaveAttribute('datetime', at)
    expect(time).toHaveAttribute('title', at)
    expect(time?.textContent).toBe(new Date(at).toLocaleString('en'))
    try {
      await act(async () => {
        await i18n.changeLanguage('zh-CN')
      })
      expect(summary).toHaveTextContent('近期事件')
      expect(details?.open).toBe(true)
      expect(time?.textContent).toBe(new Date(at).toLocaleString('zh-CN'))
      expect(details).toHaveTextContent('77 个点')
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en')
      })
    }
  })

  it('uses one whole route at the freshness boundary and drops unauthorized cached rows', async () => {
    const list = { transports: [{ ...transport(2), delivery }] }
    const stats = {
      ...STATS,
      transport_stats: {
        mqtt1: { ...transport(3), published: 66, delivery: { ...delivery, dropped: 9 } },
      },
    }
    vi.mocked(api.getTransports).mockResolvedValue(list)
    const { qc } = renderPage()
    const diagnose = await screen.findByRole('button', { name: 'Diagnose delivery: mqtt1' })
    const updatedAt = Date.now()
    act(() => {
      qc.setQueryData(['transports'], list, { updatedAt })
      qc.setQueryData(['stats'], stats, { updatedAt })
    })
    expect(await screen.findByText('Published: 66')).toBeTruthy()
    expect(screen.getByText('Final drops').nextElementSibling).toHaveTextContent('9')
    act(() => {
      qc.setQueryData(['transports'], list, { updatedAt: updatedAt + 1 })
    })
    expect(await screen.findByText('Published: 5')).toBeTruthy()
    expect(screen.getByText('Final drops').nextElementSibling).toHaveTextContent('1')
    vi.mocked(api.getTransports).mockRejectedValueOnce(new Error('timeout'))
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['transports'] })
    })
    expect(await screen.findByText(/Last successful snapshot:/)).toBeTruthy()
    expect(diagnose).toBeDisabled()
    vi.mocked(api.getTransports).mockRejectedValueOnce(new ApiError(403, 'denied'))
    vi.mocked(api.getDrivers).mockRejectedValueOnce(new ApiError(403, 'denied'))
    await act(async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['transports'] }),
        qc.invalidateQueries({ queryKey: ['drivers'] }),
      ])
    })
    await waitFor(() => {
      expect(screen.queryByText('mqtt1')).toBeNull()
      expect(screen.queryByText('plc1')).toBeNull()
    })
    expect(screen.queryByText(/Recent events/)).toBeNull()
    expect(screen.queryByText(/Last successful snapshot:/)).toBeNull()
  })

  it('does not infer delivery from legacy publish counts and opens diagnosis for the selected transport', async () => {
    setActiveConnection({ instanceId: 'inst1', baseUrl: 'http://localhost', secret: '' })
    try {
      renderPage()
      expect(await screen.findByText('No delivery data reported for this route.')).toBeTruthy()
      expect(screen.getByText('Published: 5')).toBeTruthy()
      expect(screen.queryByText('Primary confirmed')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Diagnose delivery: mqtt1' }))
      expect(screen.getByText('diagnose:transport:mqtt1:inst1')).toBeTruthy()
    } finally {
      setActiveConnection(null)
    }
  })
})

describe('DashboardPage — dead-letter card honesty', () => {
  it('names the card after what it shows and lures to the alerts page with the current error-event count', async () => {
    useAlertStore.setState({
      events: [
        { level: 8, type: 'ERROR', payload: 'driver reset', timestamp: '2026-01-01T12:00:00Z' },
        { level: 4, type: 'WARN', payload: 'backpressure', timestamp: '2026-01-01T12:00:01Z' },
      ],
    })

    renderPage()

    // Title matches the content (failed writes), not a phantom "alerts" claim.
    expect(await screen.findByText('Dead Letter Queue (failed writes)')).toBeTruthy()
    // Only the ERROR-level event is counted, and the badge links to the alerts page.
    const badge = screen.getByText('Error events: 1')
    expect(badge.closest('a')?.getAttribute('href')).toContain('/corec/inst1/monitor/alerts')
  })

  it('the row-5 header link reads "View All" and points at the alerts page', async () => {
    renderPage()

    expect(await screen.findByText('Dead Letter Queue (failed writes)')).toBeTruthy()
    // Not a third "Manage" clone — the link says view-all and means the
    // alerts page.
    const link = screen.getByText('View All').closest('a')
    expect(link).toBeTruthy()
    expect(link?.getAttribute('href')).toContain('/corec/inst1/monitor/alerts')
    expect(screen.queryAllByText('Manage')).toHaveLength(2) // driver + transport rows only
  })

  it('shows no error-event badge when the global feed holds no error events', async () => {
    renderPage()

    expect(await screen.findByText('Dead Letter Queue (failed writes)')).toBeTruthy()
    expect(screen.queryByText(/Error events:/)).toBeNull()
  })

  it('never presents a failed or inconsistent queue response as empty; retry recovers', async () => {
    vi.mocked(api.getDeadLetters)
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ count: 2, failed_writes: [] })
    renderPage()
    const retry = await screen.findByRole('button', { name: /Retry: Dead Letter Queue/ })
    expect(screen.queryByText('No failed writes recorded')).toBeNull()
    fireEvent.click(retry)
    await waitFor(() => expect(api.getDeadLetters).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(retry).not.toBeDisabled())
    expect(screen.queryByText('No failed writes recorded')).toBeNull()
    fireEvent.click(retry)
    expect(await screen.findByText('No failed writes recorded')).toBeTruthy()
  })

  it('retains a dated queue on refresh failure and hides it after an auth failure', async () => {
    vi.mocked(api.getDeadLetters).mockResolvedValueOnce({ count: 1, failed_writes: [DEAD_LETTER] })
    const { qc } = renderPage()
    expect(await screen.findByText('[plc1] pump = true')).toBeTruthy()
    vi.mocked(api.getDeadLetters).mockRejectedValueOnce(new Error('timeout'))
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['deadLetters'] })
    })
    expect(await screen.findByText(/Last successful snapshot:/)).toBeTruthy()
    expect(screen.getByText('[plc1] pump = true')).toBeTruthy()
    vi.mocked(api.getDeadLetters).mockRejectedValueOnce(new ApiError(403, 'denied'))
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['deadLetters'] })
    })
    await waitFor(() => expect(screen.queryByText('[plc1] pump = true')).toBeNull())
    expect(screen.queryByText('No failed writes recorded')).toBeNull()
  })

  it('empty queue renders a neutral "no failed writes" state, not a health claim', async () => {
    renderPage()

    expect(await screen.findByText('No failed writes recorded')).toBeTruthy()
    expect(screen.queryByText(/All systems healthy/i)).toBeNull()
  })

  it('renders failed-write rows with the actual number of attempts', async () => {
    vi.mocked(api.getDeadLetters).mockResolvedValue({ failed_writes: [DEAD_LETTER], count: 1 })

    renderPage()

    expect(await screen.findByText('[plc1] pump = true')).toBeTruthy()
    expect(screen.getByText('Attempts: 3')).toBeTruthy()
  })
})

describe('DashboardPage — stale snapshot instead of page collapse', () => {
  it('keeps the last good data and shows a retry banner when a refresh fails', async () => {
    const { qc } = renderPage()
    expect(await screen.findByText('Dead Letter Queue (failed writes)')).toBeTruthy()
    // Real data rendered (total publish from the stats snapshot).
    expect(screen.getByText('Pub: 100')).toBeTruthy()
    expect(screen.queryByText(/Refresh failed/)).toBeNull()

    // Next poll fails — the page must NOT collapse into the full-page error.
    vi.mocked(api.getStats).mockRejectedValue(new Error('network down'))
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['stats'] })
    })

    expect(await screen.findByText(/Refresh failed — showing snapshot from/)).toBeTruthy()
    // The snapshot data is still on screen.
    expect(screen.getByText('Pub: 100')).toBeTruthy()
    expect(screen.queryByText('Failed to load dashboard data')).toBeNull()

    // Manual retry re-fires the query instead of waiting for the 5s poll.
    const callsBefore = vi.mocked(api.getStats).mock.calls.length
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    await waitFor(() =>
      expect(vi.mocked(api.getStats).mock.calls.length).toBeGreaterThan(callsBefore),
    )
  })

  it('the stale banner clears itself once a refresh succeeds again', async () => {
    const { qc } = renderPage()
    expect(await screen.findByText('Pub: 100')).toBeTruthy()

    vi.mocked(api.getStats).mockRejectedValueOnce(new Error('network down'))
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['stats'] })
    })
    expect(await screen.findByText(/Refresh failed — showing snapshot from/)).toBeTruthy()

    // The manual retry now lands on the healthy mock — banner auto-dismisses.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    await waitFor(() =>
      expect(screen.queryByText(/Refresh failed — showing snapshot from/)).toBeNull(),
    )
    expect(screen.getByText('Pub: 100')).toBeTruthy()
  })

  it('still falls back to the full-page error only when the FIRST load fails with no data', async () => {
    vi.mocked(api.getStats).mockRejectedValue(new Error('server down'))

    renderPage()

    expect(await screen.findByText('Failed to load dashboard data')).toBeTruthy()
    expect(screen.queryByText(/Refresh failed/)).toBeNull()
    expect(screen.queryByText('Dead Letter Queue (failed writes)')).toBeNull()
  })
})

describe('DashboardPage — sample-rate honesty', () => {
  it('renders the fractional points/sec verbatim instead of rounding it away', async () => {
    // jsdom's rAF timestamps come from a clock offset seconds away from
    // performance.now(), which corrupts the eased mid-animation values — so
    // assert on the reduced-motion path, which snaps straight to the target
    // (exactly what a reduced-motion user sees).
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
    try {
      renderPage()

      // 12.4 pts/s must stay 12.4 (one-decimal format, no pre-rounding).
      expect(await screen.findByText('12.4')).toBeTruthy()
    } finally {
      vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }))
    }
  })
})

describe('DashboardPage — status honesty', () => {
  it('renders a missing status as amber "Unknown", never a green "running" claim', async () => {
    vi.mocked(api.getStats).mockResolvedValue({ ...STATS, status: '' })

    renderPage()

    const label = await screen.findByText('Unknown')
    // The dot beside the label is amber, not the green running glow —
    // "don't know" must not look like "healthy" during a night scan.
    expect(label.previousElementSibling?.className).toContain('bg-status-warning')
    expect(label.previousElementSibling?.className).not.toContain('bg-status-running')
    expect(screen.queryByText('Running')).toBeNull()
  })

  it.each(['degraded', 'unavailable'] as const)(
    'separates running from %s offline protection and readiness',
    async (state) => {
      vi.mocked(api.getStats).mockResolvedValue({
        ...STATS,
        offline_buffer: { state },
        drivers: 0,
        transports: 0,
      })
      vi.mocked(api.getHealthzReady).mockResolvedValue({
        ready: false,
        reason: 'not initialized',
        components: { drivers: [], transports: [] },
      })
      renderPage()
      expect(
        await screen.findByText(
          new RegExp(`Process running · Offline protection ${state} · Not ready`),
        ),
      ).toBeTruthy()
      expect(screen.getByText('running').previousElementSibling?.className).not.toContain(
        'bg-status-running',
      )
      expect(screen.getByRole('link', { name: 'Diagnostics' })).toHaveAttribute(
        'href',
        '/corec/inst1/admin/diagnostics',
      )
      expect(screen.queryByText(/Idle —/)).toBeNull()
    },
  )

  it('distinguishes a verified idle instance and failed secondary queries', async () => {
    vi.mocked(api.getStats).mockResolvedValue({ ...STATS, drivers: 0, transports: 0 })
    vi.mocked(api.getDrivers).mockRejectedValue(new Error('failed'))
    vi.mocked(api.getTransports).mockRejectedValue(new Error('failed'))
    renderPage()
    expect(await screen.findByText(/Idle — no drivers or transports/)).toBeTruthy()
    expect(screen.getAllByText(/Could not verify/)).toHaveLength(2)
    expect(screen.queryByText('No drivers configured')).toBeNull()
    expect(screen.queryByText('No transports configured')).toBeNull()
  })

  it('keeps the green running glow only for an actual running/ok status', async () => {
    renderPage() // STATS ships status: 'running'

    const label = await screen.findByText('running')
    expect(label.previousElementSibling?.className).toContain('bg-status-running')
  })
})

describe('DashboardPage — online-ratio coloring', () => {
  const toneClassOf = (el: HTMLElement) => el.className

  it('100% online renders green with the "100% online" label', async () => {
    renderPage()

    const label = await screen.findByText('100% online')
    expect(toneClassOf(label)).toContain('text-status-running')
    expect(screen.getByText('100% connected').className).toContain('text-status-running')
  })

  it('partial outage renders amber with the percentage visible', async () => {
    vi.mocked(api.getDrivers).mockResolvedValue({
      drivers: [driver(2, 'plc1'), driver(0, 'plc2')],
    })
    vi.mocked(api.getTransports).mockResolvedValue({
      transports: [transport(0), transport(2, 'http1')],
    })

    renderPage()

    const driversLabel = await screen.findByText('50% online')
    expect(toneClassOf(driversLabel)).toContain('text-status-warning')
    const transportsLabel = screen.getByText('50% connected')
    expect(toneClassOf(transportsLabel)).toContain('text-status-warning')
  })

  it('full outage renders red and says "All offline" / "All disconnected"', async () => {
    vi.mocked(api.getDrivers).mockResolvedValue({
      drivers: [driver(0, 'plc1'), driver(0, 'plc2')],
    })
    vi.mocked(api.getTransports).mockResolvedValue({
      transports: [transport(0)],
    })

    renderPage()

    const driversLabel = await screen.findByText('All offline')
    expect(toneClassOf(driversLabel)).toContain('text-status-error')
    const transportsLabel = screen.getByText('All disconnected')
    expect(toneClassOf(transportsLabel)).toContain('text-status-error')
    expect(screen.queryByText(/% online/)).toBeNull()
  })

  it('no configured drivers/transports renders a muted N/A, not a green claim', async () => {
    vi.mocked(api.getDrivers).mockResolvedValue({ drivers: [] })
    vi.mocked(api.getTransports).mockResolvedValue({ transports: [] })

    renderPage()

    const labels = await screen.findAllByText('N/A')
    expect(labels).toHaveLength(2)
    for (const label of labels) {
      expect(label.className).toContain('text-muted-foreground')
      expect(label.className).not.toContain('text-status-running')
    }
  })
})
