import { useConfigHistoryStore } from '@/stores/configHistoryStore'

export type { ConfigSnapshot } from '@/stores/configHistoryStore'

export function useConfigHistory() {
  const { history, addSnapshot, reset } = useConfigHistoryStore()
  return { history, addSnapshot, clearHistory: reset }
}
