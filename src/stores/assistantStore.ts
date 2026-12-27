import { useCallback, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { loadProviders, loadSelectedProvider, saveProviders } from '@/lib/assistantStorage'
import { useConnectionStore } from '@/stores/connectionStore'
import type { AssistantProvider } from '@/types/assistant'

interface AssistantSettingsState {
  providers: AssistantProvider[]
  selected: string | null
  setProviders: (list: AssistantProvider[], selectedId: string | null) => void
  /** Both write switches are in-memory only. */
  allowWrite: boolean
  setAllowWrite: (v: boolean) => void
  siteWrite: { instanceId: string; generation: number } | null
  setSiteAllowWrite: (v: boolean) => void
}

export const useAssistantStore = create<AssistantSettingsState>((set) => ({
  providers: loadProviders(),
  selected: loadSelectedProvider()?.id ?? null,
  setProviders: (list, selectedId) => {
    const providers = saveProviders(list, selectedId)
    const selected = providers.some((p) => p.id === selectedId) ? selectedId : null
    set({ providers, selected })
  },
  allowWrite: false,
  siteWrite: null,
  setAllowWrite: (allowWrite) =>
    set((s) => ({ allowWrite, siteWrite: allowWrite ? s.siteWrite : null })),
  setSiteAllowWrite: (value) => {
    const instanceId = getActiveConnection()?.instanceId
    set((s) => ({
      siteWrite:
        value && s.allowWrite && instanceId
          ? { instanceId, generation: getConnectionGeneration() }
          : null,
    }))
  },
}))

function siteAllowed({ allowWrite, siteWrite }: AssistantSettingsState): boolean {
  return (
    allowWrite &&
    siteWrite !== null &&
    siteWrite.generation === getConnectionGeneration() &&
    siteWrite.instanceId === getActiveConnection()?.instanceId
  )
}

/** Dispatch must recheck the live connection, not the last render's switch. */
export function isSiteWriteAllowed(): boolean {
  return siteAllowed(useAssistantStore.getState())
}

export function useAssistantSettings() {
  const settings = useAssistantStore()
  const { providers, selected, setProviders, allowWrite, setAllowWrite, setSiteAllowWrite } =
    settings
  // The connection mirror notifies on an identical reconnect too.
  const generation = useSyncExternalStore(useConnectionStore.subscribe, getConnectionGeneration)
  const setCurrentSiteWrite = useCallback(
    (value: boolean) => {
      if (generation === getConnectionGeneration()) setSiteAllowWrite(value)
    },
    [generation, setSiteAllowWrite],
  )
  return {
    providers,
    selected,
    provider: providers.find((p) => p.id === selected) ?? null,
    allowWrite,
    setProviders,
    setAllowWrite,
    siteAllowWrite: siteAllowed(settings),
    setSiteAllowWrite: setCurrentSiteWrite,
  }
}
