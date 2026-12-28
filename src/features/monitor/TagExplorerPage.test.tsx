// @vitest-environment jsdom
// Exercise the real query, URL filters and rows with a controlled socket and REST layer.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TagExplorerPage } from '@/features/monitor/TagExplorerPage'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'
import type { DataPoint } from '@/types/models'

// The seeded count arrives via react-query → seed effect → deferred re-render;
// on cold transforms that chain can outlive the 1s default async timeout.
configure({ asyncUtilTimeout: 4000 })

// The page's useTagExplorerStream instantiates CoreCWebSocket — record
// constructor args so the URL-param test can assert the driver filter
// reached the socket, and stub the rest so no real socket opens.
const socketArgs: unknown[][] = []
vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    constructor(...args: unknown[]) {
      socketArgs.push(args)
    }
    destroy = vi.fn()
  },
}))

vi.mock('@/api/endpoints', () => ({
  getTagSnapshot: vi.fn(),
  getDrivers: vi.fn(),
  writeTag: vi.fn(),
}))

import * as api from '@/api/endpoints'

// Shared-tree CI runs up to a dozen jsdom workers at once; the multi-step
// dialog/page interactions here can outlive vitest's 5s default testTimeout
// even while every wait is already patience-tuned via asyncUtilTimeout.
vi.setConfig({ testTimeout: 15_000 })

// themeStore reads the system theme via matchMedia at module scope, which
// jsdom does not implement — stub it before any module import evaluates.
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
})

const point = (over: Partial<DataPoint>): DataPoint => ({
  driver: 'plc1',
  device: '',
  tag: 'seed',
  value: 1,
  type: 'int32',
  quality: 0,
  timestamp: '2026-01-01T12:00:00Z',
  ...over,
})

const seed = {
  scope: { driver: '' },
  startedAt: 0,
  complete: true,
  points: [
    point({ tag: 'pump', driver: 'plc1', is_stale: true }),
    point({ tag: 'temp', driver: 'plc2', quality: 1 }),
    point({ tag: 'level', driver: 'plc1', is_stale: true, quality: 2 }),
  ],
}

function renderPage(initialEntry = '/corec/inst1/monitor/tags') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/corec/:id/monitor/tags" element={<TagExplorerPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.clearAllMocks()
  socketArgs.length = 0
  useConnectionStore.getState().setConnected(true)
  vi.mocked(api.getTagSnapshot).mockResolvedValue(seed)
  vi.mocked(api.getDrivers).mockResolvedValue({
    drivers: [
      {
        name: 'plc1',
        type: 'modbus',
        state: 2,
        last_read: '',
        last_error: '',
        tag_count: 2,
        read_count: 1,
        error_count: 0,
        reconnect_count: 0,
      },
      {
        name: 'plc2',
        type: 's7',
        state: 2,
        last_read: '',
        last_error: '',
        tag_count: 1,
        read_count: 1,
        error_count: 0,
        reconnect_count: 0,
      },
    ],
  })
})

afterEach(() => {
  cleanup()
})

describe('TagExplorerPage — problem-point filters', () => {
  it('seeds the REST snapshot and shows the total count', async () => {
    renderPage()

    expect(await screen.findByText('Points: 3')).toBeTruthy()
  })

  it('the stale-only toggle narrows the set to stale tags only', async () => {
    renderPage()
    expect(await screen.findByText('Points: 3')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Stale Tags Only' }))

    // pump + level are stale; temp is fresh.
    await screen.findByText('Points: 2')
    expect(screen.queryByText('Points: 3')).toBeNull()
  })

  it('combining stale-only with a search term can reach the empty state, and the reset clears it in one click', async () => {
    renderPage()
    expect(await screen.findByText('Points: 3')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('Search...'), {
      target: { value: 'temp' },
    })
    await screen.findByText('Points: 1')

    fireEvent.click(screen.getByRole('checkbox', { name: 'Stale Tags Only' }))
    // Filters are active and matched nothing — the empty state says
    // so (instead of blaming filters the operator never set) and offers
    // the one-click reset.
    await screen.findByText('No tags match your filters')

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    // One click restores the unfiltered view.
    await screen.findByText('Points: 3')
    expect(screen.queryByText('No tags match your filters')).toBeNull()
  })

  it('keeps a focused disclosure by tuple across live virtual reordering and releases it on blur', async () => {
    const height = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300)
    const rowHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(96)
    try {
      const points = Array.from({ length: 80 }, (_, i) =>
        point({
          tag: 'pressure',
          device: `pump-${i}`,
          timestamp: new Date(1800000000000 + i).toISOString(),
          value: i,
        }),
      )
      vi.mocked(api.getTagSnapshot).mockResolvedValueOnce({ ...seed, points })
      const { container } = renderPage()
      await screen.findByText('Points: 80')
      const sort = screen.getByRole('button', { name: 'Timestamp' })
      act(() => sort.focus())
      fireEvent.click(sort)
      expect(sort).toHaveFocus()
      expect(sort.closest('th')).toHaveAttribute('aria-sort', 'ascending')
      const toggle = await screen.findByRole('button', { name: /Details.*pump-0 .*pressure/ })
      act(() => toggle.focus())
      fireEvent.click(toggle)
      const body = toggle.closest('tbody')
      expect(body).toHaveAttribute('data-index', '0')
      expect(screen.getByRole('option', { name: 'pump-70' })).toBeTruthy()
      expect(container.querySelector('tbody[data-index="70"]')).toBeNull()
      const receive = socketArgs[0][2] as (frame: DataPoint) => void
      act(() => receive({ ...points[0], value: 123456, timestamp: '2030-01-01T00:00:00Z' }))
      await screen.findByText('123456')
      expect(toggle).toHaveFocus()
      expect(toggle).toHaveAttribute('aria-expanded', 'true')
      expect(toggle.closest('tbody')).toBe(body)
      expect(body).toHaveAttribute('data-index', '79')
      expect(container.querySelectorAll('tbody[data-index]').length).toBeLessThan(20)
      act(() => sort.focus())
      expect(screen.queryByText('123456')).toBeNull()
      fireEvent.click(sort)
      expect(sort).toHaveFocus()
      expect(sort.closest('th')).toHaveAttribute('aria-sort', 'descending')
      expect(screen.getByText('123456').closest('tbody')).toHaveAttribute('data-index', '0')
      act(() => receive({ ...points[15], value: 222333, timestamp: '2030-01-01T00:00:01Z' }))
      const latest = await screen.findByText('222333')
      expect(latest.closest('tbody')).toHaveAttribute('data-index', '0')
      expect(latest.closest('tbody')).toHaveTextContent('pump-15')
      expect(screen.getByText('123456').closest('tbody')).toHaveAttribute('data-index', '1')
      expect(socketArgs).toHaveLength(1)
      expect(api.getTagSnapshot).toHaveBeenCalledTimes(1)
    } finally {
      height.mockRestore()
      rowHeight.mockRestore()
    }
  })

  it('opens its /tags/stream socket exactly once for the unfiltered view', async () => {
    renderPage()
    expect(await screen.findByText('Points: 3')).toBeTruthy()

    expect(socketArgs).toHaveLength(1)
    expect(socketArgs[0]?.[0]).toBe('/tags/stream')
  })
})

describe('TagExplorerPage — dead-letter deep-link prefill', () => {
  it('prefills the driver filter and search box from ?driver=&tag=', async () => {
    renderPage('/corec/inst1/monitor/tags?driver=plc1&tag=pump')

    // Search box prefilled with the tag from the URL.
    expect(await screen.findByDisplayValue('pump')).toBeTruthy()
    // Driver-scoped + tag-filtered: only pump matches (level is plc1 but
    // doesn't match 'pump'; temp is plc2).
    await screen.findByText('Points: 1')
    // The driver param reached the /tags/stream subscription too.
    expect(socketArgs[0]?.[1]).toEqual({ driver: 'plc1' })
  })

  it('matches an exact tuple rather than a substring, and clears one selected filter at a time', async () => {
    vi.mocked(api.getTagSnapshot).mockResolvedValueOnce({
      ...seed,
      points: [
        point({ tag: 'temp', device: 'a/b', value: 111, group: 'all' }),
        point({ tag: 'temp', device: 'c', value: 222, group: 'all' }),
        point({ tag: 'temp-extra', device: 'a/b', value: 333, group: 'all' }),
      ],
    })
    renderPage('/corec/inst1/monitor/tags?driver=plc1&device=a%2Fb&tag=temp&group=all&quality=good')
    await screen.findByText('Points: 1')
    expect(screen.getByText('111')).toBeTruthy()
    expect(screen.queryByText('222')).toBeNull()
    expect(screen.queryByText('333')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Remove filter: Device: a\/b/ }))
    await screen.findByText('Points: 2')
    expect(screen.getByText('222')).toBeTruthy()
    expect(screen.getByText('Group: all')).toBeTruthy()
    expect(screen.getByText('Quality: Good')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a/b' } })
    await screen.findByText('333')
    expect(screen.queryByText('222')).toBeNull()
  })

  it('a tag param without a driver still prefills the search only', async () => {
    renderPage('/corec/inst1/monitor/tags?tag=temp')

    expect(await screen.findByDisplayValue('temp')).toBeTruthy()
    await screen.findByText('Points: 1')
    expect(socketArgs[0]?.[1]).toEqual({})
  })
})

describe('TagExplorerPage — snapshot discovery', () => {
  it('warns about partial or failed refreshes without dropping previously visible rows', async () => {
    vi.mocked(api.getTagSnapshot)
      .mockResolvedValueOnce(seed)
      .mockResolvedValueOnce({ ...seed, complete: false, points: [] })
      .mockRejectedValueOnce(new Error('offline'))
    renderPage()
    await screen.findByText('Points: 3')
    const refresh = screen.getByRole('button', { name: 'Refresh' })
    fireEvent.click(refresh)
    await screen.findByText(/returned a partial snapshot/)
    expect(screen.getByText('Points: 3')).toBeTruthy()
    fireEvent.click(refresh)
    await screen.findByText(/Snapshot refresh failed/)
    expect(screen.getByText('Points: 3')).toBeTruthy()
  })

  it('distinguishes a snapshot, handshake and valid frame; a reconnect refreshes the snapshot once', async () => {
    renderPage()
    await screen.findByText('Points: 3')
    expect(screen.getByText(/Snapshot received:/)).toBeTruthy()
    const receive = socketArgs[0][2] as (payload: unknown) => void
    const status = socketArgs[0][3] as (state: string) => void
    act(() => {
      status('open')
      receive({})
    })
    expect(screen.getByText(/waiting for a valid sample/)).toBeTruthy()
    expect(screen.queryByText(/Last valid sample received/)).toBeNull()
    act(() => receive(point({ tag: 'pump', value: -111.25, type: 'float32' })))
    await screen.findByText('-111.25')
    expect(screen.getByText('Tag stream: receiving samples')).toBeTruthy()
    act(() => status('closed'))
    expect(screen.getByText(/Tag stream unavailable/)).toBeTruthy()
    expect(screen.getByText(/Last valid sample received/)).toBeTruthy()
    expect(screen.getByText(/Showing last known values/)).toBeTruthy()
    act(() => {
      status('connecting')
      status('open')
    })
    await waitFor(() => expect(api.getTagSnapshot).toHaveBeenCalledTimes(2))
    expect(screen.getByText(/waiting for a valid sample/)).toBeTruthy()
  })

  it('distinguishes an empty partial inventory from an empty instance and supports drivers named all', async () => {
    vi.mocked(api.getTagSnapshot).mockResolvedValueOnce({ ...seed, points: [], complete: false })
    renderPage('/corec/inst1/monitor/tags?driver=all')
    await screen.findByText(/returned a partial snapshot/)
    expect(screen.getByText('Points: unknown')).toBeTruthy()
    expect(screen.queryByText(/No tags yet|No tags match/)).toBeNull()
    expect(socketArgs[0]?.[1]).toEqual({ driver: 'all' })
  })

  it('does not report an empty installation when the first snapshot fails', async () => {
    vi.mocked(api.getTagSnapshot).mockRejectedValueOnce(new Error('offline'))
    renderPage()
    await screen.findByText('offline')
    expect(screen.getByText('Points: unknown')).toBeTruthy()
    expect(screen.queryByText(/No tags yet/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText('Points: 3')
  })

  it('a refresh that finds backend-added tags surfaces the discovery notice', async () => {
    vi.mocked(api.getTagSnapshot)
      .mockResolvedValueOnce(seed)
      .mockResolvedValueOnce({
        ...seed,
        points: [...seed.points, point({ tag: 'extra', driver: 'plc1' })],
      })

    renderPage()
    await screen.findByText('Points: 3')

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    // The reconcile discovered one new tag — notice + updated count, no
    // hidden "manual refresh" knowledge required.
    expect(await screen.findByText('1 new tags discovered')).toBeTruthy()
    await screen.findByText('Points: 4')
  })
})
