// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useNavIndicator } from '@/components/layout/useNavIndicator'

function renderIndicator() {
  const container = document.createElement('div')
  container.getBoundingClientRect = () => new DOMRect(20, 40, 200, 150)
  container.scrollLeft = 5
  container.scrollTop = 80
  const a = document.createElement('a')
  const b = document.createElement('a')
  a.getBoundingClientRect = () => new DOMRect(19, 12, 184, 44)
  b.getBoundingClientRect = () => new DOMRect(19, 60, 184, 44)
  const containerRef = { current: container }
  const itemRefs = {
    current: new Map([
      ['a', a],
      ['b', b],
    ]),
  }
  const initialProps: { key?: string; collapsed: boolean } = { key: 'a', collapsed: false }
  const hook = renderHook(
    ({ key, collapsed }) => useNavIndicator(containerRef, itemRefs, key, collapsed),
    { initialProps },
  )
  return { ...hook, a, b }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useNavIndicator', () => {
  it('starts at the scrolled content position and retargets immediately on rapid route changes', () => {
    const { result, rerender } = renderIndicator()
    expect(result.current.visible).toBe(true)
    expect(result.current.className).toBeUndefined()
    expect(result.current.style).toMatchObject({
      transform: 'translate(4px, 52px)',
      width: 184,
      height: 44,
      borderRadius: '0.5rem',
      pointerEvents: 'none',
    })
    rerender({ key: 'b', collapsed: false })
    expect(result.current.style.transform).toBe('translate(4px, 100px)')
    expect(result.current.className).toBe('selection-glide')
    expect(result.current.style).not.toHaveProperty('transition')
    expect(result.current.style).not.toHaveProperty('willChange')
    rerender({ key: 'a', collapsed: false })
    expect(result.current.style.transform).toBe('translate(4px, 52px)')
    expect(result.current.className).toBe('selection-glide')
  })

  it('snaps across rail changes, including simultaneous navigation, without a settle timer', () => {
    vi.useFakeTimers()
    const { result, rerender, a, b } = renderIndicator()
    rerender({ key: 'b', collapsed: false })
    a.getBoundingClientRect = () => new DOMRect(15, -40, 36, 36)
    b.getBoundingClientRect = () => new DOMRect(15, 2, 36, 36)
    rerender({ key: 'b', collapsed: true })
    expect(result.current.className).toBeUndefined()
    expect(result.current.style).toMatchObject({
      transform: 'translate(0px, 42px)',
      width: 36,
      height: 36,
      borderRadius: '9999px',
    })
    rerender({ key: 'a', collapsed: true })
    expect(result.current.className).toBe('selection-glide')
    b.getBoundingClientRect = () => new DOMRect(19, 60, 184, 44)
    rerender({ key: 'b', collapsed: false })
    expect(result.current.className).toBeUndefined()
    expect(result.current.style.width).toBe(184)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops an interrupted glide on viewport resize even before the layout changes', () => {
    const { result, rerender } = renderIndicator()
    rerender({ key: 'b', collapsed: false })
    expect(result.current.className).toBe('selection-glide')
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current.className).toBeUndefined()
    expect(result.current.style.transform).toBe('translate(4px, 100px)')
    rerender({ key: 'a', collapsed: false })
    expect(result.current.className).toBe('selection-glide')
  })

  it('realigns on viewport resize without sliding and never glides from a missing selection', () => {
    const { result, rerender, b } = renderIndicator()
    rerender({ key: 'b', collapsed: false })
    b.getBoundingClientRect = () => new DOMRect(19, 70, 192, 44)
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(result.current.style.transform).toBe('translate(4px, 110px)')
    expect(result.current.style.width).toBe(192)
    expect(result.current.className).toBeUndefined()
    rerender({ key: 'missing', collapsed: false })
    expect(result.current.visible).toBe(false)
    expect(result.current.style.opacity).toBe(0)
    rerender({ key: undefined, collapsed: false })
    rerender({ key: 'a', collapsed: false })
    expect(result.current.visible).toBe(true)
    expect(result.current.className).toBeUndefined()
  })
})
