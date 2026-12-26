import { type CSSProperties, type RefObject, useLayoutEffect, useState } from 'react'

function itemBox(container: HTMLElement, item: HTMLElement) {
  // Layout offsets are already scroll-independent, even inside a transformed dialog.
  if (item.offsetParent === container) {
    return {
      x: item.offsetLeft,
      y: item.offsetTop,
      width: item.offsetWidth,
      height: item.offsetHeight,
    }
  }
  const origin = container.getBoundingClientRect()
  const box = item.getBoundingClientRect()
  return {
    x: box.left - origin.left - container.clientLeft + container.scrollLeft,
    y: box.top - origin.top - container.clientTop + container.scrollTop,
    width: box.width,
    height: box.height,
  }
}

type Selection = ReturnType<typeof itemBox> & {
  key: string
  borderRadius: string
  glide: boolean
}

/** Only a selection change in the same layout can move the highlight with a transition. */
export function useSlidingIndicator(
  containerRef: RefObject<HTMLDivElement | null>,
  itemRefs: RefObject<Map<string, HTMLElement>>,
  activeKey: string | undefined,
  borderRadius = '0.375rem',
) {
  const [selection, setSelection] = useState<Selection | null>(null)

  useLayoutEffect(() => {
    const container = containerRef.current
    const item = activeKey === undefined ? undefined : itemRefs.current.get(activeKey)
    if (!container || !item || activeKey === undefined) {
      setSelection(null)
      return
    }

    let disposed = false
    const measure = (source: 'selection' | 'observer' | 'viewport') => {
      if (disposed) return
      const box = itemBox(container, item)
      setSelection((prev) => {
        const sameLayout = prev !== null && prev.borderRadius === borderRadius
        const moved = !prev || prev.x !== box.x || prev.y !== box.y
        // The initial ResizeObserver notification must not interrupt an ongoing glide.
        if (
          sameLayout &&
          prev.key === activeKey &&
          !moved &&
          prev.width === box.width &&
          prev.height === box.height
        ) {
          return source === 'viewport' && prev.glide ? { ...prev, glide: false } : prev
        }
        return {
          ...box,
          key: activeKey,
          borderRadius,
          glide: source === 'selection' && sameLayout && prev.key !== activeKey && moved,
        }
      })
    }

    measure('selection')
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure('observer'))
    observer?.observe(container)
    for (const target of itemRefs.current.values()) observer?.observe(target)
    const onResize = () => measure('viewport')
    window.addEventListener('resize', onResize)
    return () => {
      disposed = true
      observer?.disconnect()
      window.removeEventListener('resize', onResize)
    }
  }, [activeKey, borderRadius, containerRef, itemRefs])

  const style: CSSProperties = {
    position: 'absolute',
    top: 0,
    left: 0,
    width: selection?.width,
    height: selection?.height,
    transform: selection ? `translate(${selection.x}px, ${selection.y}px)` : undefined,
    borderRadius: selection?.borderRadius,
    opacity: selection ? 1 : 0,
    pointerEvents: 'none',
  }
  return {
    visible: selection !== null,
    className: selection?.glide ? 'selection-glide' : undefined,
    style,
  }
}
