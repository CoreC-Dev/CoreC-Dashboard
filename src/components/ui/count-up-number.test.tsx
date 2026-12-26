// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CountUpNumber } from '@/components/ui/count-up-number'

afterEach(() => {
  cleanup()
})

describe('CountUpNumber — current readings only', () => {
  it('preserves the node for identical text and immediately presents the next actual reading', () => {
    const view = render(<CountUpNumber value={10.2} />)
    const initial = screen.getByText('10')
    view.rerender(<CountUpNumber value={10.4} />)
    expect(screen.getByText('10')).toBe(initial)
    view.rerender(<CountUpNumber value={80} />)
    expect(screen.getByText('80')).not.toBe(initial)
    view.rerender(<CountUpNumber value={Number.NaN} />)
    expect(screen.getByText('—')).toBeTruthy()
  })

  it('passes the raw fractional value to a custom format (12.4 stays 12.4)', () => {
    render(<CountUpNumber value={12.4} format={(n) => n.toFixed(1)} />)
    expect(screen.getByText('12.4')).toBeTruthy()
  })

  it('keeps rounding inside the DEFAULT format so integer KPIs stay integers', () => {
    render(<CountUpNumber value={1234.5} />)
    expect(screen.getByText('1,235')).toBeTruthy()
  })

  it('a custom integer format can still round (formatNumber wrappers keep their contract)', () => {
    render(<CountUpNumber value={99.6} format={(n) => Math.round(n).toLocaleString()} />)
    expect(screen.getByText('100')).toBeTruthy()
  })
})
