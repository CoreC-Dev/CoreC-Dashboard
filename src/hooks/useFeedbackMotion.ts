import { useEffectEvent, useLayoutEffect, useRef } from 'react'

/** Keep only the inert visual until its own closing keyframe finishes or is cancelled. */
export function useFeedbackMotion(open: boolean, onExited: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const remove = useEffectEvent(onExited)

  useLayoutEffect(() => {
    const node = ref.current
    if (open || !node) return

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const animations = reduced ? [] : node.getAnimations?.()
    const exit = animations?.find(
      (animation) =>
        'animationName' in animation &&
        animation.playState === 'running' &&
        animation.effect?.getComputedTiming().endTime !== Infinity,
    )
    const finished = exit?.finished
    if (!finished) {
      remove()
      return
    }

    let current = true
    const finish = () => {
      if (current) remove()
    }
    finished.then(finish, finish)
    return () => {
      current = false
    }
  }, [open])

  return { ref, 'data-state': open ? 'open' : 'closed', inert: !open, 'aria-hidden': !open }
}
