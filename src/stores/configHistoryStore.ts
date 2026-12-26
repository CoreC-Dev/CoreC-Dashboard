import { create } from 'zustand'

const MAX_HISTORY_SNAPSHOTS = 10

export interface ConfigSnapshot {
  timestamp: number
  yaml: string
  action: string
  etag?: string
}

export interface ConfigHistoryState {
  history: ConfigSnapshot[]
  addSnapshot: (yaml: string, action?: string, etag?: string) => void
  reset: () => void
}

/** Connection-local submissions can include credentials. Never read or write browser storage. */
export const useConfigHistoryStore = create<ConfigHistoryState>((set) => ({
  history: [],
  addSnapshot: (yaml, action = 'PUT /configs', etag) => {
    const snapshot = { timestamp: Date.now(), yaml, action, etag }
    set(({ history }) => ({ history: [snapshot, ...history].slice(0, MAX_HISTORY_SNAPSHOTS) }))
  },
  reset: () => set({ history: [] }),
}))
