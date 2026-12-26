// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModeSwitcher } from '@/components/admin/ConfigCenterParts'
import { useSlidingIndicator } from '@/components/layout/useSlidingIndicator'
import '@/i18n'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useSlidingIndicator', () => {
  it('tracks a bordered, scrolled row and ignores stale or redundant resize notifications', () => {
    const callbacks: Array<() => void> = []
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          callbacks.push(callback)
        }
        observe() {}
        disconnect = disconnect
      },
    )
    const row = document.createElement('div')
    Object.defineProperties(row, { clientLeft: { value: 1 }, clientTop: { value: 1 } })
    row.scrollLeft = 132
    row.scrollTop = 3
    row.getBoundingClientRect = () => new DOMRect(20, 10, 300, 30)
    const first = document.createElement('button')
    const second = document.createElement('button')
    first.getBoundingClientRect = () => new DOMRect(-107, 10, 100, 28)
    second.getBoundingClientRect = () => new DOMRect(1, 10, 148, 24)
    const containerRef = { current: row }
    const itemRefs = {
      current: new Map([
        ['one', first],
        ['two', second],
      ]),
    }
    const { result, rerender, unmount } = renderHook(
      (key: string) => useSlidingIndicator(containerRef, itemRefs, key),
      { initialProps: 'one' },
    )
    expect(result.current.style.transform).toBe('translate(4px, 2px)')
    expect(result.current.className).toBeUndefined()
    rerender('two')
    expect(result.current.style).toMatchObject({
      transform: 'translate(112px, 2px)',
      width: 148,
      height: 24,
    })
    expect(result.current.className).toBe('selection-glide')
    act(() => callbacks[0]())
    expect(result.current.style.transform).toBe('translate(112px, 2px)')
    act(() => callbacks[1]())
    expect(result.current.style.transform).toBe('translate(112px, 2px)')
    expect(result.current.className).toBe('selection-glide')
    second.getBoundingClientRect = () => new DOMRect(13, 10, 150, 26)
    act(() => callbacks[1]())
    expect(result.current.style.transform).toBe('translate(124px, 2px)')
    expect(result.current.style.width).toBe(150)
    expect(result.current.className).toBeUndefined()
    unmount()
    expect(disconnect).toHaveBeenCalledTimes(2)
  })

  it('uses unscaled layout coordinates when the row is the offset parent', () => {
    const row = document.createElement('div')
    row.scrollLeft = 100
    const item = document.createElement('button')
    Object.defineProperties(item, {
      offsetParent: { value: row },
      offsetLeft: { value: 124 },
      offsetTop: { value: 3 },
      offsetWidth: { value: 84 },
      offsetHeight: { value: 28 },
    })
    const { result } = renderHook(() =>
      useSlidingIndicator({ current: row }, { current: new Map([['step', item]]) }, 'step'),
    )
    expect(result.current.style).toMatchObject({
      transform: 'translate(124px, 3px)',
      width: 84,
      height: 28,
    })
  })

  it('puts the glide only on the existing Form/YAML highlight, not on the buttons', () => {
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLButtonElement,
    ) {
      return this.previousElementSibling?.tagName === 'BUTTON'
        ? new DOMRect(106, 2, 128, 30)
        : new DOMRect(2, 2, 104, 30)
    })
    const { container, rerender } = render(<ModeSwitcher mode="form" onSetMode={vi.fn()} />)
    const overlay = container.querySelector('span[aria-hidden]')
    expect(overlay).not.toHaveClass('selection-glide')
    rerender(<ModeSwitcher mode="yaml" onSetMode={vi.fn()} />)
    expect(container.querySelectorAll('.selection-glide')).toHaveLength(1)
    expect(overlay).toHaveClass('selection-glide')
    expect(overlay).toHaveStyle({ transform: 'translate(106px, 2px)', width: '128px' })
    expect(container.querySelector('button:last-child')).toHaveAttribute('aria-pressed', 'true')
  })
})
