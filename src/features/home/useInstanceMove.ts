import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CoreCInstance } from '@/types/models'

/** Measure only the adjacent pair on an explicit move. Polls, filters, and
 * responsive grid reflows never animate. React keeps the keyed nodes and order. */
export function useInstanceMove(instances: readonly CoreCInstance[]) {
  const { t } = useTranslation()
  const grid = useRef<HTMLDivElement>(null)
  const pending = useRef<{ node: HTMLElement; rect: DOMRect }[]>([])
  const [announcement, announce] = useState('')
  const prepareMove = useCallback(
    (from: number, to: number, name: string) => {
      announce(t('instances.movedTo', { name, position: to + 1, total: instances.length }))
      if (!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) return
      const pair = [grid.current?.children[from], grid.current?.children[to]]
      pending.current = pair.flatMap((node) =>
        node instanceof HTMLElement ? [{ node, rect: node.getBoundingClientRect() }] : [],
      )
      // Read the current on-screen positions before cancelling a previous swap.
      for (const { node } of pending.current) node.removeAttribute('data-moving')
    },
    [instances.length, t],
  )

  useLayoutEffect(() => {
    if (!pending.current.length || !instances.length) return
    const moves = pending.current.map(({ node, rect }) => {
      const next = node.getBoundingClientRect()
      const dx = rect.left - next.left
      const dy = rect.top - next.top
      // Never fly diagonally across a row boundary or past the viewport.
      const wrap = Math.abs(dx) > next.width + 32 || Math.abs(dy) > window.innerHeight / 2
      return { node, offset: wrap ? `0 ${Math.sign(dy) * 8}px` : `${dx}px ${dy}px` }
    })
    pending.current = []
    const stop = () => {
      for (const { node } of moves) {
        node.removeAttribute('data-moving')
        node.style.removeProperty('--move-from')
      }
      window.removeEventListener('resize', stop)
    }
    for (const { node, offset } of moves) {
      node.style.setProperty('--move-from', offset)
      node.dataset.moving = ''
    }
    window.addEventListener('resize', stop)
    const animations = moves.flatMap(({ node }) => node.getAnimations?.() ?? [])
    let current = true
    void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      if (current) stop()
    })
    return () => {
      current = false
      stop()
    }
  }, [instances])

  return { grid, prepareMove, announcement }
}
