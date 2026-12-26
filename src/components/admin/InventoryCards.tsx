import { type ReactNode, useDeferredValue } from 'react'
import { ListCardsSkeleton } from '@/components/ui/page-skeleton'

/** Let navigation paint before mounting a large inventory. Only defer the first
 * mount, never a filter, a new reading or the availability of an action. */
export function InventoryCards<T extends { name: string }>({
  items,
  children,
}: {
  items: readonly T[]
  children: (item: T) => ReactNode
}) {
  const ready = useDeferredValue(true, items.length <= 24)
  if (!ready) return <ListCardsSkeleton cards={12} className="col-span-full min-h-dvh" />
  return items.map((item) => <InventoryItem key={item.name} item={item} render={children} />)
}

// A card is an individual work unit, not one synchronous loop over all renderers.
function InventoryItem<T>({ item, render }: { item: T; render: (item: T) => ReactNode }) {
  return render(item)
}
