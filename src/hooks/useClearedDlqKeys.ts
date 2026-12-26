import { useSyncExternalStore } from 'react'
import { writeScope } from '@/api/writeTarget'

const hidden = new Map<symbol, ReadonlySet<string>>()
const empty = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Hiding isn't deletion or acknowledgement; all entries return on reload. */
export function useClearedDlqKeys() {
  const scope = writeScope()
  const clearedDlqKeys = useSyncExternalStore(
    subscribe,
    () => (scope && hidden.get(scope)) ?? empty,
  )
  function setClearedDlqKeys(keys: Set<string>) {
    if (!scope || scope !== writeScope()) return
    hidden.set(scope, new Set([...keys].slice(-1000)))
    for (const notify of listeners) notify()
  }
  return { clearedDlqKeys, setClearedDlqKeys }
}
