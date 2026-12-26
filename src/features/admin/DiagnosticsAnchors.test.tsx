// @vitest-environment jsdom
// Behavior: the diagnostics page's six stacked sections get an
// in-page table of contents (jump chips), and the pprof developer tools
// fold into a collapsed "Advanced debugging" section so the operator's
// page ends at the write history.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getMetricsText } from '@/api/endpoints'
import { DiagnosticsPage } from '@/features/admin/DiagnosticsPage'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'
import { InstanceRoute } from '@/test/InstanceRoute'

vi.setConfig({ testTimeout: 15_000 })

vi.mock('@/api/endpoints', () => ({
  getMetricsText: vi.fn().mockResolvedValue('corec_goroutines 42\n'),
  getWriteHistoryFiltered: vi.fn().mockResolvedValue({ writes: [], count: 0 }),
  getVersion: vi.fn().mockResolvedValue({ version: '0.9.2-mock' }),
  getHealthzLive: vi.fn().mockResolvedValue({ status: 'alive' }),
  getHealthzReady: vi.fn().mockResolvedValue({ ready: true }),
  getConfigsRaw: vi.fn().mockResolvedValue('drivers: []\n'),
}))

// The xterm terminal and the /logs socket cannot run under jsdom — same
// inert stubs as the render-smoke suite.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    open = vi.fn()
    loadAddon = vi.fn()
    writeln = vi.fn()
    clear = vi.fn()
    dispose = vi.fn()
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn()
    dispose = vi.fn()
  },
}))
vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    destroy = vi.fn()
  },
}))

function renderPage(search = '') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false, staleTime: Infinity } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <InstanceRoute page="admin/diagnostics" search={search}>
        <DiagnosticsPage />
      </InstanceRoute>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  useConnectionStore.getState().setConnected(true)
  await i18n.changeLanguage('en')
  // jsdom has no scrollIntoView; stub it to observe chip jumps.
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.mocked(Element.prototype.scrollIntoView).mockClear()
})

describe('diagnostics page IA', () => {
  it.each([false, true])(
    'shows the aggregate age at publish and separate internal losses (reversed: %s)',
    async (reversed) => {
      const metrics = [
        'corec_data_age_seconds_bucket{transport="slow",le="0.1"} 0',
        'corec_data_age_seconds_bucket{transport="slow",le="+Inf"} 1',
        'corec_data_age_seconds_bucket{transport="fast",le="0.1"} 1',
        'corec_data_age_seconds_bucket{transport="fast",le="+Inf"} 1',
        'corec_data_age_seconds_sum{transport="slow"} 5',
        'corec_data_age_seconds_count{transport="slow"} 1',
        'corec_data_age_seconds_sum{transport="fast"} 0.1',
        'corec_data_age_seconds_count{transport="fast"} 1',
        'corec_data_age_seconds 900',
        'corec_dropped_total 13',
        'corec_databus_dropped_total{channel="main"} 2',
        'corec_databus_dropped_total{channel="priority"} 4',
        'corec_slow_subscriber_dropped_total 1',
        'corec_log_dropped_total 6',
        'corec_read_latency_seconds_count{driver="a"} 5',
        'corec_read_latency_seconds_count{driver="b"} 1',
        'corec_read_latency_seconds_sum{driver="b"} 3',
      ]
      vi.mocked(getMetricsText).mockResolvedValueOnce(
        (reversed ? metrics.reverse() : metrics).join('\n'),
      )
      renderPage()
      expect(await screen.findByText('2.550s')).toBeTruthy()
      expect(screen.getByText('Average data age at publish')).toBeTruthy()
      expect(screen.getByText('n=2 · Σ=5.100s')).toBeTruthy()
      expect(screen.getByText('p50: 100.00ms · p95: > 100.00ms · p99: > 100.00ms')).toBeTruthy()
      expect(screen.getByText('≤ 100.00ms').nextElementSibling?.textContent).toBe('1')
      expect(screen.getByText('> 100.00ms').nextElementSibling?.textContent).toBe('1')
      expect(screen.queryByText(/max age/i)).toBeNull()
      expect(screen.getByText('n=6 · Σ=N/A')).toBeTruthy()
      expect(screen.getByText('Internal drops').nextElementSibling?.textContent).toBe('13')
      expect(screen.getByText('Main bus').nextElementSibling?.textContent).toBe('2')
      expect(screen.getByText('Priority bus').nextElementSibling?.textContent).toBe('4')
      expect(screen.getByText('Slow subscribers').nextElementSibling?.textContent).toBe('1')
      expect(screen.getByText('Log events').nextElementSibling?.textContent).toBe('6')
    },
  )

  it('shows an unavailable snapshot rather than empty metrics as zero', async () => {
    vi.mocked(getMetricsText).mockRejectedValueOnce(new Error('offline'))
    renderPage()
    expect(await screen.findByText(/Could not load the metrics snapshot/)).toBeTruthy()
    expect(screen.getByText('Internal drops').nextElementSibling?.textContent).toBe('N/A')
    expect(screen.getByText('Average data age at publish').nextElementSibling?.textContent).toBe(
      'N/A',
    )
  })

  it('renders one jump chip per section, in reading order', async () => {
    renderPage()

    const chips = await screen.findAllByTestId('section-anchor-nav')
    expect(chips).toHaveLength(1)
    for (const label of [
      'Health',
      'Live streams',
      'Event terminal',
      'Metrics',
      'Write history',
      'Advanced debugging',
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }

    // Every chip has a real scroll target in the DOM.
    for (const id of [
      'diagnostics-health',
      'diagnostics-streams',
      'diagnostics-terminal',
      'diagnostics-metrics',
      'diagnostics-writes',
      'diagnostics-advanced',
    ]) {
      expect(document.getElementById(id)).toBeTruthy()
    }
  })

  it('chips scroll to their section (never href-hash, HashRouter-safe)', async () => {
    renderPage()
    await screen.findByTestId('section-anchor-nav')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Metrics' }))
    })
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Write history' }))
    })
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(2)
  })

  it('pprof is folded by default and expands on demand', async () => {
    renderPage()

    expect(await screen.findByText('Advanced debugging (pprof) (developers)')).toBeTruthy()
    expect(screen.queryByText('/debug/pprof/heap')).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Toggle advanced debugging section' }))
    })
    expect(screen.getByText('/debug/pprof/heap')).toBeTruthy()
    expect(screen.getByText('/debug/pprof/mutex')).toBeTruthy()
  })

  it('respects changes to reduced motion on each explicit jump', async () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: false })
    vi.stubGlobal('matchMedia', matchMedia)
    renderPage()
    const chip = await screen.findByRole('button', { name: 'Metrics' })
    fireEvent.click(chip)
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({
      behavior: 'smooth',
      block: 'start',
    })
    matchMedia.mockReturnValue({ matches: true })
    fireEvent.click(chip)
    expect(Element.prototype.scrollIntoView).toHaveBeenLastCalledWith({
      behavior: 'instant',
      block: 'start',
    })
  })

  it('a ?section= deep link lands on that section (write-history hop)', async () => {
    renderPage('?section=writes')
    await screen.findByTestId('section-anchor-nav')
    // The write-history deep link scrolls the page to the writes section,
    // not the top.
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: 'instant' }),
    )
  })
})
