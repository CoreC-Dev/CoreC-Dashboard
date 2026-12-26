import { useEffect } from 'react'
import { PROBE_INTERVAL_MS, probeSavedInstance, useInstanceStore } from '@/stores/instanceStore'

/** One homepage lifetime covers automatic checks and manual retries. */
let home: AbortController | undefined

export function useHomepageProbe(): void {
  useEffect(() => {
    const owner = new AbortController()
    home = owner
    const refresh = () => {
      for (const target of useInstanceStore.getState().instances) {
        if (!target.connectLater && target.secret) void probeSavedInstance(target.id, owner.signal)
      }
    }
    refresh()
    const timer = setInterval(refresh, PROBE_INTERVAL_MS)
    return () => {
      clearInterval(timer)
      owner.abort()
      if (home === owner) home = undefined
    }
  }, [])
}

export async function probeOneInstance(id: string): Promise<void> {
  await probeSavedInstance(id, home?.signal)
}
