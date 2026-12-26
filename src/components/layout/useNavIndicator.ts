import type { RefObject } from 'react'
import { useSlidingIndicator } from '@/components/layout/useSlidingIndicator'

export function useNavIndicator(
  containerRef: RefObject<HTMLDivElement | null>,
  itemRefs: RefObject<Map<string, HTMLElement>>,
  activeKey: string | undefined,
  collapsed: boolean,
) {
  return useSlidingIndicator(containerRef, itemRefs, activeKey, collapsed ? '9999px' : '0.5rem')
}
