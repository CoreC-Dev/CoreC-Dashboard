import { create } from 'zustand'
import { PROBE_INTERVAL_MS, type ProbeErrorKind, probeConnection } from '@/api/connectionProbe'
import { type ImportResult, planInstanceImport } from '@/lib/instanceImport'
import {
  safePersist,
  safeRead,
  safeRemove,
  safeSessionPersist,
  safeSessionRead,
} from '@/lib/storage'

import type { CoreCInstance } from '@/types/models'

export type { CoreCInstance, ImportResult, ProbeErrorKind }
export { PROBE_INTERVAL_MS }

/**
 * i18n keys for rendering each probe failure kind; components translate
 * at render time.
 */
export const PROBE_ERROR_I18N_KEYS: Record<ProbeErrorKind, string> = {
  unavailable: 'instances.probeUnavailable',
  unauthorized: 'instances.probeUnauthorized',
  unreachable: 'instances.probeUnreachable',
  timeout: 'instances.probeTimeout',
}

const pending = new Map<string, AbortController>()

function invalidate(id: string) {
  pending.get(id)?.abort()
  pending.delete(id)
}

interface InstanceState {
  instances: CoreCInstance[]
  /** IDs of instances currently being probed (connection test). */
  probing: Record<string, boolean>
  /** Per-instance failure kind from the last probe (null = last probe ok). */
  probeErrors: Record<string, ProbeErrorKind | null>
  /**
   * True when the last persist to localStorage FAILED (quota exceeded /
   * private mode / storage disabled) — the in-memory list will be lost on
   * refresh. Surfaced as a visible warning instead of silent data loss.
   */
  persistFailed: boolean
  /** True = secrets are also written to localStorage (opt-in, XSS-exposed). */
  rememberSecrets: boolean

  addInstance: (data: Omit<CoreCInstance, 'id' | 'createdAt' | 'sortOrder'>) => string
  updateInstance: (id: string, data: Partial<Omit<CoreCInstance, 'id' | 'createdAt'>>) => void
  deleteInstance: (id: string) => void
  getInstance: (id: string) => CoreCInstance | undefined
  reorderInstances: (orderedIds: string[]) => void
  setProbeResult: (
    id: string,
    ok: boolean,
    info?: CoreCInstance['lastKnownInfo'],
    error?: ProbeErrorKind,
  ) => void
  setProbing: (id: string, probing: boolean) => void
  exportInstances: (includeSecrets?: boolean) => string
  importInstances: (json: string, mode?: 'merge' | 'replace') => ImportResult
  clearAll: () => void
  setRememberSecrets: (remember: boolean) => void
}

const STORAGE_KEY = 'corec_instances'
/**
 * Secrets default to sessionStorage (survive reload, not browser restart).
 * rememberSecrets opt-in additionally writes localStorage — readable by
 * any XSS on this origin.
 */
const SECRETS_STORAGE_KEY = 'corec_instance_secrets'
const REMEMBER_SECRETS_KEY = 'corec_remember_secrets'
let rememberSecretsPersisted = safeRead(REMEMBER_SECRETS_KEY) === 'true'

function parseSecretMap(raw: string | null): Record<string, string> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') return parsed as Record<string, string>
  } catch {
    /* best-effort */
  }
  return {}
}

function withoutProbe(instance: CoreCInstance): CoreCInstance {
  const { lastKnownInfo: _info, lastConnectedAt: _time, ...rest } = instance
  return rest
}

function stripSecret(instance: CoreCInstance) {
  const { secret: _secret, ...rest } = withoutProbe(instance)
  return rest
}

function loadInstances(): CoreCInstance[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        // Merge secrets from the secret map (sessionStorage authoritative) back into instances.
        const secrets = loadSecrets()
        const instances = parsed.map((inst: CoreCInstance) => ({
          ...withoutProbe(inst),
          secret: secrets[inst.id] ?? inst.secret ?? '',
        }))
        if (parsed.some((i) => i.lastKnownInfo || i.lastConnectedAt)) persistInstances(instances)
        return instances
      }
    }
  } catch (e) {
    console.error('Failed to parse instance storage', e)
  }
  return []
}

/**
 * Load the id→secret map: sessionStorage authoritative; a localStorage
 * copy is merged in, kept only with rememberSecrets, else removed.
 */
function loadSecrets(): Record<string, string> {
  const fromSession = parseSecretMap(safeSessionRead(SECRETS_STORAGE_KEY))
  const legacy = parseSecretMap(safeRead(SECRETS_STORAGE_KEY))
  const merged = { ...legacy, ...fromSession }
  safeSessionPersist(SECRETS_STORAGE_KEY, JSON.stringify(merged))
  if (rememberSecretsPersisted) {
    safePersist(SECRETS_STORAGE_KEY, JSON.stringify(merged))
  } else {
    safeRemove(SECRETS_STORAGE_KEY)
  }
  return merged
}

/**
 * Persist metadata to localStorage and secrets to sessionStorage
 * (localStorage copy only with rememberSecrets opt-in);
 * false = a write failed → callers flag `persistFailed`.
 */
function persistInstances(instances: CoreCInstance[]): boolean {
  // Store non-sensitive metadata in localStorage (persistent).
  const safeInstances = instances.map((i) => stripSecret(i))
  const metaOk = safePersist(STORAGE_KEY, JSON.stringify(safeInstances))
  // Secrets go to sessionStorage; only an explicit opt-in copies them to
  // localStorage. Otherwise any stale long-lived copy is removed.
  const secrets: Record<string, string> = {}
  for (const inst of instances) {
    if (inst.secret) {
      secrets[inst.id] = inst.secret
    }
  }
  const payload = JSON.stringify(secrets)
  const sessionOk = safeSessionPersist(SECRETS_STORAGE_KEY, payload)
  if (rememberSecretsPersisted) {
    return metaOk && sessionOk && safePersist(SECRETS_STORAGE_KEY, payload)
  }
  safeRemove(SECRETS_STORAGE_KEY)
  return metaOk && sessionOk
}

function generateId(): string {
  return `inst_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

const initialInstances = loadInstances()

export const useInstanceStore = create<InstanceState>((set, get) => ({
  instances: initialInstances,
  probing: {},
  probeErrors: {},
  persistFailed: false,
  rememberSecrets: rememberSecretsPersisted,

  addInstance: (data) => {
    const id = generateId()
    const now = new Date().toISOString()
    const maxSort = get().instances.reduce((max, i) => Math.max(max, i.sortOrder), 0)
    const instance: CoreCInstance = {
      ...data,
      id,
      createdAt: now,
      sortOrder: maxSort + 1,
    }
    const next = [...get().instances, instance]
    const persisted = persistInstances(next)
    set({ instances: next, persistFailed: !persisted })
    return id
  },

  updateInstance: (id, data) => {
    const { probing, probeErrors, instances } = get()
    const current = get().getInstance(id)
    if (!current) return
    const updated = { ...current, ...data }
    const changed =
      current.baseUrl !== updated.baseUrl ||
      current.secret !== updated.secret ||
      current.useProxy !== updated.useProxy ||
      current.connectLater !== updated.connectLater
    const next = instances.map((i) => (i.id !== id ? i : changed ? withoutProbe(updated) : updated))
    const persisted = persistInstances(next)
    if (changed) {
      invalidate(id)
      const { [id]: _p, ...restProbing } = probing
      const { [id]: _e, ...restErrors } = probeErrors
      set({
        instances: next,
        probing: restProbing,
        probeErrors: restErrors,
        persistFailed: !persisted,
      })
    } else set({ instances: next, persistFailed: !persisted })
  },

  deleteInstance: (id) => {
    invalidate(id)
    const next = get().instances.filter((i) => i.id !== id)
    const persisted = persistInstances(next)
    const { probing, probeErrors } = get()
    const { [id]: _p, ...restProbing } = probing
    const { [id]: _e, ...restErrors } = probeErrors
    set({
      instances: next,
      probing: restProbing,
      probeErrors: restErrors,
      persistFailed: !persisted,
    })
  },

  getInstance: (id) => get().instances.find((i) => i.id === id),

  reorderInstances: (orderedIds) => {
    const map = new Map(orderedIds.map((id, idx) => [id, idx + 1]))
    const next = get()
      .instances.map((i) => {
        const sortOrder = map.get(i.id) ?? i.sortOrder
        return sortOrder === i.sortOrder ? i : { ...i, sortOrder }
      })
      .sort((a, b) => a.sortOrder - b.sortOrder)
    const persisted = persistInstances(next)
    set({ instances: next, persistFailed: !persisted })
  },

  setProbing: (id, probing) => {
    const { probing: cur } = get()
    set({ probing: { ...cur, [id]: probing } })
  },

  setProbeResult: (id, ok, info, error) => {
    const { instances, probeErrors, probing } = get()
    if (!get().getInstance(id)) return
    invalidate(id)
    const next = instances.map((i) => {
      if (i.id !== id) return i
      if (!ok) return error === 'unauthorized' ? withoutProbe(i) : i
      return {
        ...i,
        lastConnectedAt: new Date().toISOString(),
        lastKnownInfo: info ?? i.lastKnownInfo,
      }
    })
    set({
      instances: next,
      probing: { ...probing, [id]: false },
      probeErrors: { ...probeErrors, [id]: ok ? null : (error ?? 'unreachable') },
    })
  },

  exportInstances: (includeSecrets = false) => {
    const instances = get().instances.map(includeSecrets ? withoutProbe : stripSecret)
    return JSON.stringify(instances, null, 2)
  },

  importInstances: (json, mode = 'merge') => {
    const replace = mode === 'replace'
    const { result, next } = planInstanceImport(json, replace ? [] : get().instances)
    if (result.parseError || !result.added) return result
    if (replace) for (const id of pending.keys()) invalidate(id)
    const persisted = persistInstances(next)
    set({
      instances: next,
      persistFailed: !persisted,
      ...(replace ? { probing: {}, probeErrors: {} } : {}),
    })
    return result
  },

  setRememberSecrets: (remember) => {
    if (remember === rememberSecretsPersisted) {
      set({ rememberSecrets: remember })
      return
    }
    rememberSecretsPersisted = remember
    if (remember) safePersist(REMEMBER_SECRETS_KEY, 'true')
    else safeRemove(REMEMBER_SECRETS_KEY)
    const persisted = persistInstances(get().instances)
    set({ rememberSecrets: remember, persistFailed: !persisted })
  },

  clearAll: () => {
    for (const id of pending.keys()) invalidate(id)
    const persisted = persistInstances([])
    set({ instances: [], probing: {}, probeErrors: {}, persistFailed: !persisted })
  },
}))

/** One owner per instance, including manual retries and route changes. An
 * aborted request may still resolve, so check ownership again before commit. */
export async function probeSavedInstance(id: string, owner?: AbortSignal, includeVersion = false) {
  const { getInstance, setProbeResult, setProbing } = useInstanceStore.getState()
  const target = getInstance(id)
  if (!target || owner?.aborted) return
  invalidate(id)
  const request = new AbortController()
  pending.set(id, request)
  const cancel = () => {
    if (pending.get(id) !== request) return
    invalidate(id)
    setProbing(id, false)
  }
  owner?.addEventListener('abort', cancel, { once: true })
  setProbing(id, true)
  try {
    const result = await probeConnection(target, request.signal, includeVersion)
    if (pending.get(id) !== request) return
    pending.delete(id)
    const current = getInstance(id)
    if (
      !current ||
      current.secret !== target.secret ||
      current.baseUrl !== target.baseUrl ||
      current.useProxy !== target.useProxy
    ) {
      setProbing(id, false)
      return
    }
    if (result.ok) setProbeResult(id, true, result.info)
    else setProbeResult(id, false, undefined, result.kind)
    return result
  } finally {
    owner?.removeEventListener('abort', cancel)
  }
}
