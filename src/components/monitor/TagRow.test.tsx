// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { TagRow } from '@/components/monitor/TagRow'
import i18n from '@/i18n'
import { tagKey } from '@/lib/tagExplorer'
import type { DataPoint } from '@/types/models'

const now = Date.parse('2026-03-15T08:00:00Z')
const point = (over: Partial<DataPoint> = {}): DataPoint => ({
  driver: 'plc1',
  device: 'meter-01',
  group: 'line3',
  tag: 'temperature',
  value: 42.5,
  type: 'float32',
  quality: 0,
  timestamp: new Date(now - 180_000).toISOString(),
  ...over,
})

const toggle = vi.fn()
function row(over: Partial<DataPoint> = {}, tick = 0, expanded = false) {
  return (
    <table>
      <tbody>
        <TagRow
          point={point(over)}
          now={Date.now()}
          flashTick={tick}
          onToggle={toggle}
          details={expanded ? <button type="button">Write</button> : null}
        />
      </tbody>
    </table>
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  toggle.mockClear()
})

describe('TagRow', () => {
  it('keeps a complete path and value with unit, quality, staleness and absolute time, with no fixed height or ellipsis', () => {
    const driver = 'plc1:'.repeat(30)
    const device = 'station/'.repeat(20)
    const { container } = render(
      row({
        driver,
        device,
        value: -1234567.89012,
        quality: 2,
        metadata: { unit: 'kPa' },
        is_stale: true,
      }),
    )
    for (const label of [
      driver,
      device,
      'temperature',
      '-1234567.89012',
      'kPa',
      'Uncertain',
      'Stale',
    ])
      expect(screen.getByText(label)).toBeTruthy()
    expect(container.querySelector('time')?.dateTime).toBe(point().timestamp)
    expect(container.querySelector('time')?.textContent).toContain(
      new Date(point().timestamp).toLocaleString(),
    )
    expect(container.querySelector('.truncate, .overflow-hidden')).toBeNull()
    expect(container.querySelector('tr')?.style.height).toBe('')
    expect(screen.getByRole('rowheader')).toHaveTextContent(device)
  })

  it('only reveals actions inside an explicit, named disclosure keyed by the whole tuple', () => {
    const view = render(row())
    const button = screen.getByRole('button', { name: /Details.*plc1.*meter-01.*temperature/ })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Write')).toBeNull()
    fireEvent.click(button)
    expect(toggle).toHaveBeenCalledExactlyOnceWith(tagKey(point()))
    view.rerender(row({}, 0, true))
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById(button.getAttribute('aria-controls') ?? '')).toContainElement(
      screen.getByText('Write'),
    )
    fireEvent.click(screen.getByText('Write'))
    expect(toggle).toHaveBeenCalledTimes(1)
  })

  it('distinguishes no value, unsafe integers, and false', () => {
    const view = render(row({ value: null, device: undefined }))
    expect(screen.getByText('No reading')).toBeTruthy()
    expect(screen.getByText('—')).toBeTruthy()
    view.rerender(row({ type: 'uint64', value: 2 ** 53 }))
    expect(screen.getByText(/Approximate only/)).toBeTruthy()
    view.rerender(row({ type: 'bool', value: false }))
    expect(screen.getByText('FALSE')).toBeTruthy()
  })

  it('ages a frozen value without a frame and does not present a future timestamp as fresh', () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const view = render(row())
    expect(screen.getByText('3m ago')).toHaveAttribute(
      'title',
      new Date(point().timestamp).toLocaleString(),
    )
    vi.setSystemTime(now + 420_000)
    view.rerender(row())
    expect(screen.getByText('10m ago')).toHaveClass('text-muted-foreground')
    view.rerender(row({ timestamp: new Date(now + 720_000).toISOString() }))
    expect(screen.getByText(/future timestamp/)).toBeTruthy()
    expect(screen.queryByText('just now')).toBeNull()
  })

  it('only highlights a changed reading, not an initial snapshot, repeat or entire row', () => {
    const view = render(row({ value: 2 }, 8))
    view.rerender(row({ value: 2 }, 9))
    expect(view.container.querySelector('.reading-highlight')).toBeNull()
    view.rerender(row({ value: 3 }, 10))
    const highlight = view.container.querySelector('.reading-highlight')
    expect(highlight?.parentElement).toBe(screen.getByText('3').closest('td'))
    view.rerender(row({ value: 3 }, 11))
    expect(view.container.querySelector('.reading-highlight')).toBe(highlight)
    expect(screen.queryByText('▲')).toBeNull()
    view.rerender(row({ value: null }, 12))
    expect(screen.getByText('No reading')).toBeTruthy()
    expect(screen.queryByText('▼')).toBeNull()
  })

  it('uses a neutral direction indicator and separate bad-quality label', () => {
    const view = render(row({ value: 50 }, 1))
    view.rerender(row({ value: 40, quality: 1 }, 2))
    expect(screen.getByText('▼')).toHaveClass('text-primary')
    expect(screen.getByText('Bad')).toBeTruthy()
    expect(view.container.querySelector('div.pointer-events-none')).toHaveClass('bg-primary/10')
    view.rerender(row({ value: 55 }, 3))
    expect(screen.getByText('▲')).toBeTruthy()
  })
})
