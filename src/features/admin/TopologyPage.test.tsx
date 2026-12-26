// @vitest-environment jsdom
// Topology-page behavior tests (flow/hover, loading states,
// row links, per-query errors).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { act } from 'react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getServerInfo } from '@/api/endpoints'
import { TopologyPage } from '@/features/admin/TopologyPage'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'

vi.setConfig({ testTimeout: 15_000 })

vi.mock('@/api/endpoints', () => {
  const drivers = [
    {
      name: 'plc1',
      type: 'modbus-tcp',
      state: 2,
      last_read: '0001-01-01T00:00:00Z',
      last_error: '',
      tag_count: 10,
      read_count: 5,
      error_count: 0,
      reconnect_count: 0,
    },
  ]
  const transports = [
    {
      name: 'mqtt-out',
      type: 'mqtt',
      state: 2,
      published: 1,
      failed: 0,
      received: 0,
      last_publish: '0001-01-01T00:00:00Z',
      queue_size: 0,
      dropped_commands: 0,
    },
  ]
  const rules = [
    {
      index: 0,
      name: 'hot-rule',
      match: 'driver == "plc1" && value > 80',
      action: 'forward',
      target: 'mqtt-out',
      priority: 10,
      disabled: false,
      hit_count: 0,
      miss_count: 0,
    },
  ]
  return {
    getDrivers: vi.fn().mockResolvedValue({ drivers }),
    getTransports: vi.fn().mockResolvedValue({ transports }),
    getRules: vi.fn().mockResolvedValue({ rules }),
    getStats: vi.fn().mockResolvedValue({ status: 'running', uptime: 10 }),
    getServerInfo: vi.fn().mockResolvedValue({ name: 'line-7', version: 'dev' }),
    getConfigs: vi.fn().mockResolvedValue({ global: {} }),
    getConfigsRaw: vi.fn().mockResolvedValue('drivers: []\n'),
  }
})

function DriverTarget() {
  const { id, name } = useParams()
  return <div>{`${id}: ${name}`}</div>
}

function renderPage(initialEntry = '/corec/i1/admin/topology') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false, staleTime: Infinity } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/" element={<div>Instance list</div>} />
          <Route path="/corec/:id/admin/topology" element={<TopologyPage />} />
          <Route path="/corec/:id/admin/drivers/:name" element={<DriverTarget />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  useConnectionStore.getState().setConnected(true)
  await i18n.changeLanguage('en')
})

afterEach(() => {
  cleanup()
})

describe('TopologyPage — server identity', () => {
  function expectIdentity(name: string, version: string) {
    expect(screen.getByText(`${i18n.t('topology.nodeId')}:`).nextElementSibling?.textContent).toBe(
      name,
    )
    expect(screen.getByText(`${i18n.t('topology.version')}:`).nextElementSibling?.textContent).toBe(
      version,
    )
    expect(screen.getAllByText(name)).toHaveLength(name === version ? 3 : 2)
  }

  it('shows the reported node in both places and keeps an actual dev version', async () => {
    renderPage()
    await waitFor(() => expectIdentity('line-7', 'dev'))
  })

  it('shows loading while server info is pending', async () => {
    vi.mocked(getServerInfo).mockReturnValueOnce(new Promise(() => {}))
    renderPage()
    await waitFor(() => expectIdentity('Loading...', 'Loading...'))
  })

  it('marks a failed request as an error and keeps the topology visible', async () => {
    vi.mocked(getServerInfo).mockRejectedValueOnce(new Error('offline'))
    renderPage()
    expect(await screen.findByText('Failed to load: server info')).toBeTruthy()
    expectIdentity('Error', 'Error')
    expect(await screen.findByTestId('topo-driver-plc1')).toBeTruthy()
  })

  it('uses localized unknowns for an unnamed server and missing version', async () => {
    await i18n.changeLanguage('zh-CN')
    try {
      vi.mocked(getServerInfo).mockResolvedValueOnce({
        name: '  ',
        version: '',
        status: 'running',
        time: '',
        uptime: '',
      })
      renderPage()
      await waitFor(() => expectIdentity('未知', '未知'))
    } finally {
      cleanup()
      await i18n.changeLanguage('en')
    }
  })
})

describe('TopologyPage — data flow', () => {
  it('plain-language title/subtitle replace the hexagon jargon', async () => {
    renderPage()
    expect(await screen.findByText('Data Flow Topology')).toBeTruthy()
    expect(
      screen.getByText('Live overview: southbound devices → engine → rules → northbound sinks'),
    ).toBeTruthy()
  })

  it('hovering a driver lights its rules and their target transports', async () => {
    renderPage()

    const driverRow = await screen.findByTestId('topo-driver-plc1')
    const hotRule = await screen.findByTestId('topo-rule-hot-rule')
    const transportRow = screen.getByTestId('topo-transport-mqtt-out')

    expect(driverRow.className).not.toContain('border-primary/60')
    expect(hotRule.className).not.toContain('border-primary/70')
    expect(transportRow.className).not.toContain('border-primary/60')

    await act(async () => {
      fireEvent.mouseEnter(driverRow)
    })

    // The plc1 rule lights up and so does the transport it targets —
    // the driver → rule → transport flow becomes visible.
    expect(driverRow.className).toContain('border-primary/60')
    expect(hotRule.className).toContain('border-primary/70')
    expect(transportRow.className).toContain('border-primary/60')

    await act(async () => {
      fireEvent.mouseLeave(driverRow)
    })
    expect(driverRow.className).not.toContain('border-primary/60')
    expect(hotRule.className).not.toContain('border-primary/70')
  })

  it('allows focus and pinned click exploration and separates disabled, tag-only, ALL and fallback edges', async () => {
    const { getConfigsRaw, getRules, getTransports } = await import('@/api/endpoints')
    vi.mocked(getConfigsRaw).mockResolvedValueOnce(
      'drivers: [{name: plc1, tags: [{name: temp}]}]\ntransports: [{name: mqtt-out, fallback: archive}, {name: archive}]',
    )
    const base = (await getRules()).rules[0]
    vi.mocked(getRules).mockResolvedValueOnce({
      rules: [
        { ...base, index: 0, name: 'off', disabled: true, match: 'ALL', target: 'other' },
        { ...base, index: 1, name: 'tag-only', match: "tag == 'temp'", continue: true },
        { ...base, index: 2, name: 'broadcast', match: 'ALL' },
      ],
    })
    const sink = (await getTransports()).transports[0]
    vi.mocked(getTransports).mockResolvedValueOnce({
      transports: [sink, { ...sink, name: 'archive' }, { ...sink, name: 'other' }],
    })
    renderPage()
    const driver = await screen.findByTestId('topo-driver-plc1')
    fireEvent.focus(driver)
    expect(await screen.findByText('May match')).toBeTruthy()
    expect(screen.getByText('Always matches')).toBeTruthy()
    expect(screen.getByText('Disabled')).toBeTruthy()
    expect(screen.getByTestId('topo-rule-off').className).not.toContain('border-primary/70')
    expect(screen.getByTestId('topo-rule-tag-only').className).toContain('border-primary/70')
    expect(screen.getByTestId('topo-rule-broadcast').className).toContain('border-primary/70')
    expect(screen.getByTestId('topo-transport-archive').className).toContain('border-primary/60')
    expect(screen.getByTestId('topo-transport-other').className).not.toContain('border-primary/60')
    fireEvent.blur(driver)
    expect(screen.queryByText('May match')).toBeNull()
    const pin = screen.getByRole('button', { name: 'Trace routes for plc1' })
    fireEvent.click(pin)
    expect(pin).toHaveAttribute('aria-pressed', 'true')
    fireEvent.mouseLeave(driver)
    expect(screen.getByText('May match')).toBeTruthy()
    fireEvent.click(pin)
    expect(pin).toHaveAttribute('aria-pressed', 'false')
  })

  it('the flow arrows render between the three columns', async () => {
    renderPage()
    await screen.findByTestId('topo-driver-plc1')
    // Two decorative arrow markers (south→engine, engine→north).
    expect(document.querySelectorAll('[aria-hidden="true"] .lucide-arrow-right').length).toBe(2)
  })
})

describe('TopologyPage — every row navigates', () => {
  it('driver rows link to the driver detail page', async () => {
    renderPage()
    const row = await screen.findByTestId('topo-driver-plc1')
    expect(row.getAttribute('href')).toBe('/corec/i1/admin/drivers/plc1')
  })

  it('keeps links scoped to a second instance with reserved characters', async () => {
    renderPage('/corec/site%20B%2Fline%23%3F/admin/topology')
    const driver = await screen.findByTestId('topo-driver-plc1')
    expect(driver.getAttribute('href')).toBe('/corec/site%20B%2Fline%23%3F/admin/drivers/plc1')
    const rule = await screen.findByTestId('topo-rule-hot-rule')
    expect(rule.getAttribute('href')).toBe('/corec/site%20B%2Fline%23%3F/admin/rules')
    fireEvent.click(driver)
    expect(await screen.findByText('site B/line#?: plc1')).toBeTruthy()
  })

  it('returns to the instance list for a blank instance id', async () => {
    renderPage('/corec/%20/admin/topology')
    expect(await screen.findByText('Instance list')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('transport rows link to the transport detail page', async () => {
    renderPage()
    const row = await screen.findByTestId('topo-transport-mqtt-out')
    expect(row.getAttribute('href')).toBe('/corec/i1/admin/transports/mqtt-out')
  })

  it('rule chips link to the rules page', async () => {
    renderPage()
    const chip = await screen.findByTestId('topo-rule-hot-rule')
    expect(chip.getAttribute('href')).toBe('/corec/i1/admin/rules')
  })
})

describe('TopologyPage — loading is not "empty"', () => {
  it('a pending drivers query shows a loading state, never the no-drivers alarm', async () => {
    const { getDrivers } = await import('@/api/endpoints')
    vi.mocked(getDrivers).mockReturnValueOnce(new Promise(() => {}) as never)

    renderPage()

    // Transports settled and render; the southbound column is still
    // loading and must NOT claim "no southbound drivers attached".
    expect(await screen.findByTestId('topo-transport-mqtt-out')).toBeTruthy()
    expect(screen.queryByText('No southbound drivers attached')).toBeNull()
    expect(screen.getByRole('status', { name: 'Southbound Drivers' })).toHaveTextContent(
      'Loading...',
    )
  })

  it('a pending transports query shows a loading state, never the no-transports alarm', async () => {
    const { getTransports } = await import('@/api/endpoints')
    vi.mocked(getTransports).mockReturnValueOnce(new Promise(() => {}) as never)

    renderPage()

    expect(await screen.findByTestId('topo-driver-plc1')).toBeTruthy()
    expect(screen.queryByText('No northbound transports attached')).toBeNull()
    expect(screen.getByRole('status', { name: 'Northbound Transports' })).toHaveTextContent(
      'Loading...',
    )
  })
})

describe('TopologyPage — the error banner names what failed', () => {
  it('lists the failed queries instead of a generic error', async () => {
    const { getRules, getStats } = await import('@/api/endpoints')
    vi.mocked(getRules).mockReturnValueOnce(Promise.reject(new Error('boom')) as never)
    vi.mocked(getStats).mockReturnValueOnce(Promise.reject(new Error('boom')) as never)

    renderPage()

    // Both failures are named, joined for the active locale.
    expect(await screen.findByText('Failed to load: runtime stats and rules')).toBeTruthy()
  })
})
