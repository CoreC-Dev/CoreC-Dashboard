// @vitest-environment jsdom
// TrafficChart — the chart must say whether it is waiting for its
// first frame or frozen after a disconnect. useCoreCWebSocket is mocked so
// tests can drive the onMessage/onStatus callbacks the real socket would
// invoke. i18n English.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { cloneElement, type ReactElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TrafficChart } from '@/components/charts/TrafficChart'
import i18n from '@/i18n'
import type { TrafficFrame } from '@/types/models'

// Provide layout dimensions for the real Recharts series under jsdom.
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: ({
    children,
  }: {
    children: ReactElement<{ width: number; height: number }>
  }) => cloneElement(children, { width: 640, height: 240 }),
}))

// The callbacks the real socket would invoke, captured per mount.
const handlers: {
  message?: (f: TrafficFrame) => void
  status?: (s: string) => void
} = {}
vi.mock('@/api/hooks', () => ({
  useCoreCWebSocket: (
    _path: string,
    _params: Record<string, string>,
    onMessage: (f: TrafficFrame) => void,
    onStatus?: (s: string) => void,
  ) => {
    handlers.message = onMessage
    handlers.status = onStatus
  },
}))

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  handlers.message = undefined
  handlers.status = undefined
})

afterEach(() => {
  cleanup()
})

const frame = (over: Partial<TrafficFrame> = {}): TrafficFrame => ({
  // Rate frames: the chart appends each frame
  // directly — no baseline dance.
  read_rate: 10,
  publish_rate: 5,
  dropped_rate: 0,
  ...over,
})

const driveStatus = (s: string) => {
  act(() => {
    handlers.status?.(s)
  })
}

describe('TrafficChart — status honesty overlay', () => {
  it('says "Waiting for live data…" while not a single frame has arrived', () => {
    render(<TrafficChart />)

    expect(screen.getByText('Waiting for live data…')).toBeTruthy()
    expect(screen.queryByText('Disconnected — chart updates paused')).toBeNull()
  })

  it('plots three named series with readable fractional values and a frozen data table', () => {
    const { container } = render(<TrafficChart />)
    act(() => {
      handlers.message?.(frame())
      handlers.message?.(frame({ read_rate: 1234.5, publish_rate: 3.75, dropped_rate: 0.125 }))
    })
    expect(container.querySelectorAll('path.recharts-area-curve')).toHaveLength(3)
    expect(screen.getByText(/slow subscribers and log events/)).toBeTruthy()
    const legend = (name: string) => screen.getAllByText(name)[0].nextElementSibling?.textContent
    expect(legend('Read / s')).toBe('1,234.5')
    expect(legend('Publish / s')).toBe('3.75')
    expect(legend('Internal drops / s')).toBe('0.125')
    fireEvent.click(screen.getByText('Show sample values'))
    const rows = () => within(screen.getByRole('table')).getAllByRole('row')
    expect(rows()).toHaveLength(3)
    expect(
      within(rows()[2])
        .getAllByRole('cell')
        .map((el) => el.textContent),
    ).toEqual(['1,234.5', '3.75', '0.125'])
    fireEvent.click(screen.getByRole('button', { name: 'Freeze chart' }))
    act(() => {
      for (let i = 0; i < 30; i++) handlers.message?.(frame({ dropped_rate: i }))
    })
    expect(legend('Internal drops / s')).toBe('0.125')
    expect(rows()).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Resume chart' }))
    expect(rows()).toHaveLength(26)
    expect(legend('Internal drops / s')).toBe('29')
  })

  it('does not invent zero rates from malformed or cumulative frames', () => {
    render(<TrafficChart />)
    act(() => {
      handlers.message?.({ read_rate: 44 })
      handlers.message?.({ read: 100, publish: 50, dropped: 10 })
    })
    expect(screen.getByText('Waiting for live data…')).toBeTruthy()
    expect(screen.queryByText('Show sample values')).toBeNull()
  })

  it('clears the overlay once frames flow', () => {
    render(<TrafficChart />)
    driveStatus('open')
    // Rate frames render a point immediately; the second keeps it live.
    act(() => {
      handlers.message?.(frame())
      handlers.message?.(frame({ read_rate: 20 }))
    })

    expect(screen.queryByText('Waiting for live data…')).toBeNull()
  })

  it('announces "updates paused" over the frozen data after a drop', () => {
    render(<TrafficChart />)
    driveStatus('open')
    act(() => {
      handlers.message?.(frame())
      handlers.message?.(frame({ read_rate: 20 }))
    })

    driveStatus('closed')

    expect(screen.getByText('Disconnected — chart updates paused')).toBeTruthy()
  })

  it('clears the disconnected pill once the socket reopens', () => {
    render(<TrafficChart />)
    driveStatus('open')
    act(() => {
      handlers.message?.(frame())
      handlers.message?.(frame({ read_rate: 20 }))
    })
    driveStatus('closed')
    expect(screen.getByText('Disconnected — chart updates paused')).toBeTruthy()

    driveStatus('open')

    expect(screen.queryByText('Disconnected — chart updates paused')).toBeNull()
  })
})
