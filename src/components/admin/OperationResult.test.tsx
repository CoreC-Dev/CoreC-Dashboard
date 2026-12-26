// @vitest-environment jsdom
// OperationResult: the shared transient feedback strip. Success green /
// error red, operation context, 5s auto-fade, manual close — and a repeat
// of the same operation must re-show the strip.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OperationResult } from '@/components/admin/OperationResult'
import i18n from '@/i18n'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const OK = { type: 'success' as const, text: 'Config applied and hot-reloaded.' }
const FAIL = { type: 'error' as const, text: 'engine busy' }

function mockExit(node: HTMLElement) {
  let finish!: () => void
  let cancel!: () => void
  const finished = new Promise<void>((resolve, reject) => {
    finish = resolve
    cancel = reject
  })
  const getAnimations = vi.fn(() => [
    { animationName: 'notice-out', playState: 'running', finished },
  ])
  Object.assign(node, { getAnimations })
  return { finish, cancel, getAnimations }
}

describe('OperationResult rendering', () => {
  it('renders nothing without a status', () => {
    const { container } = render(<OperationResult status={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows a success strip with role=status, the context label and the text', () => {
    render(<OperationResult status={OK} context="Connection parameters" />)

    const strip = screen.getByRole('status')
    expect(strip).toHaveClass('notice-motion')
    expect(strip).toHaveAttribute('data-state', 'open')
    expect(strip).toHaveTextContent('Connection parameters')
    expect(strip).toHaveTextContent('Config applied and hot-reloaded.')
    expect(strip.className).toContain('bg-status-running/10')
  })

  it('shows an error strip with role=alert', () => {
    render(<OperationResult status={FAIL} />)

    const strip = screen.getByRole('alert')
    expect(strip).toHaveTextContent('engine busy')
    expect(strip.className).toContain('bg-status-error/10')
  })
})

describe('OperationResult dismissal', () => {
  it('auto-fades after 5s and notifies the parent', () => {
    const onDismiss = vi.fn()
    render(<OperationResult status={OK} onDismiss={onDismiss} />)

    act(() => {
      vi.advanceTimersByTime(4999)
    })
    expect(screen.getByRole('status')).toBeTruthy()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.queryByRole('status')).toBeNull()
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('auto-fade disabled at autoDismissMs=0 (the parent owns clearing)', () => {
    render(<OperationResult status={OK} autoDismissMs={0} />)

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.getByRole('status')).toBeTruthy()
  })

  it('closes manually via the X button and notifies the parent', () => {
    const onDismiss = vi.fn()
    render(<OperationResult status={OK} onDismiss={onDismiss} />)

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(OK.text)).toBeNull()
    act(() => vi.advanceTimersByTime(5000))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('re-shows when the same operation repeats (new status object, same text)', () => {
    const { rerender } = render(<OperationResult status={OK} />)

    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.queryByRole('status')).toBeNull()

    // Re-applying produces a fresh object with identical text — the strip
    // must come back, not stay hidden on the stale verdict.
    rerender(<OperationResult status={{ type: 'success', text: OK.text }} />)
    expect(screen.getByRole('status')).toBeTruthy()
  })

  it('does not restart the fade on plain re-renders carrying the same object', () => {
    const { rerender } = render(<OperationResult status={OK} />)

    act(() => {
      vi.advanceTimersByTime(3000)
    })
    rerender(<OperationResult status={OK} />)
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    // 3s + re-render + 2s = the single 5s window elapsed: hidden.
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('OperationResult motion', () => {
  it('keeps focus and the same entrance across unrelated renders, but enters for a new result', () => {
    const { rerender } = render(<OperationResult status={OK} />)
    const strip = screen.getByRole('status')
    const close = screen.getByRole('button')
    close.focus()
    rerender(<OperationResult status={OK} context="Connection parameters" />)
    expect(screen.getByRole('status')).toBe(strip)
    expect(close).toHaveFocus()

    rerender(<OperationResult status={{ ...OK }} />)
    expect(screen.getByRole('status')).not.toBe(strip)
    expect(screen.getByRole('status')).toHaveAttribute('data-state', 'open')
  })

  it('notifies at the deadline and retains only the inert visual until the animation finishes', async () => {
    const first = vi.fn()
    const latest = vi.fn()
    const { rerender } = render(<OperationResult status={FAIL} onDismiss={first} />)
    const strip = screen.getByRole('alert')
    const close = screen.getByRole('button')
    const exit = mockExit(strip)
    act(() => vi.advanceTimersByTime(4000))
    rerender(<OperationResult status={FAIL} onDismiss={latest} />)
    act(() => vi.advanceTimersByTime(1000))
    expect(first).not.toHaveBeenCalled()
    expect(latest).toHaveBeenCalledTimes(1)
    expect(strip).toHaveAttribute('data-state', 'closed')
    expect(strip).toHaveAttribute('inert')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(close).toBeDisabled()
    fireEvent.click(close)
    rerender(<OperationResult status={null} onDismiss={latest} />)
    act(() => vi.advanceTimersByTime(1000))
    expect(strip).toBeInTheDocument()
    expect(exit.getAnimations).toHaveBeenCalledTimes(1)
    await act(async () => exit.finish())
    expect(strip).not.toBeInTheDocument()
    expect(latest).toHaveBeenCalledTimes(1)
  })

  it('lets an urgent replacement interrupt a parent-owned timeout without a stale completion', async () => {
    const onDismiss = vi.fn()
    const { rerender } = render(<OperationResult status={OK} autoDismissMs={0} />)
    const strip = screen.getByRole('status')
    const exit = mockExit(strip)
    rerender(<OperationResult status={null} autoDismissMs={0} onDismiss={onDismiss} />)
    expect(strip).toHaveAttribute('data-state', 'closed')
    rerender(<OperationResult status={FAIL} onDismiss={onDismiss} />)
    expect(strip).not.toBeInTheDocument()
    const urgent = screen.getByRole('alert')
    expect(urgent).toHaveTextContent(FAIL.text)
    await act(async () => exit.finish())
    expect(screen.getByRole('alert')).toBe(urgent)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('finishes manual dismissal on animation cancellation', async () => {
    render(<OperationResult status={OK} />)
    const strip = screen.getByRole('status')
    const exit = mockExit(strip)
    fireEvent.click(screen.getByRole('button'))
    expect(strip).toHaveAttribute('data-state', 'closed')
    await act(async () => exit.cancel())
    expect(strip).not.toBeInTheDocument()
  })

  it('does not retain a cleared strip for transitions or an already finished entry', () => {
    const { rerender } = render(<OperationResult status={OK} autoDismissMs={0} />)
    const strip = screen.getByRole('status')
    const finished = Promise.resolve()
    Object.assign(strip, {
      getAnimations: () => [
        { transitionProperty: 'color', playState: 'running', finished },
        { animationName: 'notice-in', playState: 'finished', finished },
      ],
    })
    rerender(<OperationResult status={null} autoDismissMs={0} />)
    expect(strip).not.toBeInTheDocument()
  })

  it('does not wait for animations with reduced motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    render(<OperationResult status={OK} />)
    const strip = screen.getByRole('status')
    const exit = mockExit(strip)
    fireEvent.click(screen.getByRole('button'))
    expect(strip).not.toBeInTheDocument()
    expect(exit.getAnimations).not.toHaveBeenCalled()
  })
})
