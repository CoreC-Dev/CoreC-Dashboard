import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoreCInstance } from '@/stores/instanceStore'
import { useInstanceStore } from '@/stores/instanceStore'

// Storage keys mirror the module-private constants in instanceStore.ts.
const STORAGE_KEY = 'corec_instances'
const SECRETS_STORAGE_KEY = 'corec_instance_secrets'

/** Payload shape accepted by addInstance. */
type NewInstanceData = Omit<CoreCInstance, 'id' | 'createdAt' | 'sortOrder'>

/** Minimal valid payload for addInstance with optional overrides. */
function newInstanceData(overrides: Partial<NewInstanceData> = {}): NewInstanceData {
  return {
    name: 'gateway',
    baseUrl: 'http://localhost:9090',
    secret: 'secret-token',
    ...overrides,
  }
}

/** A valid import item shape (matches importInstanceSchema in instanceStore.ts). */
function validImportItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'imp-1',
    name: 'imported',
    baseUrl: 'http://imported:9090',
    secret: 'imp-secret',
    ...overrides,
  }
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  // Reset the store to a clean state (the module-level initialInstances was
  // captured once at import time; setState overrides it for each test).
  useInstanceStore.setState({
    instances: [],
    probing: {},
    probeErrors: {},
    persistFailed: false,
    rememberSecrets: false,
  })
  useInstanceStore.getState().setRememberSecrets(false)
  vi.restoreAllMocks()
})

describe('instanceStore — secret persistence', () => {
  it('stores secrets in sessionStorage, stripped from localStorage metadata', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'gw-1' }))

    const localRaw = localStorage.getItem(STORAGE_KEY)
    const secretsRaw = sessionStorage.getItem(SECRETS_STORAGE_KEY)
    expect(localRaw).toBeTruthy()
    expect(secretsRaw).toBeTruthy()
    // Default: no long-lived plaintext secret copy.
    expect(localStorage.getItem(SECRETS_STORAGE_KEY)).toBeNull()

    const localParsed = JSON.parse(localRaw as string) as Array<Record<string, unknown>>
    const secretsParsed = JSON.parse(secretsRaw as string) as Record<string, string>

    // Metadata persisted to localStorage, but the secret is stripped.
    expect(Array.isArray(localParsed)).toBe(true)
    expect(localParsed[0].id).toBe(id)
    expect(localParsed[0].secret).toBeUndefined()

    // Secret persisted to sessionStorage keyed by instance id.
    expect(secretsParsed[id]).toBe('secret-token')
  })

  it('omits empty secrets from the sessionStorage secrets map', () => {
    const id = useInstanceStore
      .getState()
      .addInstance(newInstanceData({ name: 'no-secret', secret: '' }))
    const secretsParsed = JSON.parse(
      sessionStorage.getItem(SECRETS_STORAGE_KEY) as string,
    ) as Record<string, string>
    expect(secretsParsed[id]).toBeUndefined()
  })

  it('copies secrets to localStorage only after explicit opt-in', () => {
    useInstanceStore.getState().setRememberSecrets(true)
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'remembered' }))

    const persisted = JSON.parse(localStorage.getItem(SECRETS_STORAGE_KEY) as string) as Record<
      string,
      string
    >
    expect(persisted[id]).toBe('secret-token')

    useInstanceStore.getState().setRememberSecrets(false)
    expect(localStorage.getItem(SECRETS_STORAGE_KEY)).toBeNull()
    expect(JSON.parse(sessionStorage.getItem(SECRETS_STORAGE_KEY) as string)[id]).toBe(
      'secret-token',
    )
  })
})

describe('instanceStore — CRUD', () => {
  it('addInstance appends an instance and returns its generated id', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'gw-1' }))
    expect(id).toBeTruthy()

    const instances = useInstanceStore.getState().instances
    expect(instances).toHaveLength(1)
    expect(instances[0].id).toBe(id)
    expect(instances[0].name).toBe('gw-1')
    expect(instances[0].sortOrder).toBe(1)
    expect(instances[0].createdAt).toBeTruthy()
  })

  it('addInstance assigns monotonically increasing sortOrder', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'b' }))
    const instances = useInstanceStore.getState().instances
    expect(instances[0].sortOrder).toBe(1)
    expect(instances[1].sortOrder).toBe(2)
  })

  it('updateInstance merges partial data and preserves untouched fields', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    useInstanceStore.getState().updateInstance(id, { name: 'a-updated', notes: 'new notes' })

    const inst = useInstanceStore.getState().getInstance(id)
    expect(inst?.name).toBe('a-updated')
    expect(inst?.notes).toBe('new notes')
    expect(inst?.baseUrl).toBe('http://localhost:9090')
  })

  it('deleteInstance removes the instance by id', () => {
    const id1 = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    const id2 = useInstanceStore.getState().addInstance(newInstanceData({ name: 'b' }))
    useInstanceStore.getState().deleteInstance(id1)

    const instances = useInstanceStore.getState().instances
    expect(instances).toHaveLength(1)
    expect(instances[0].id).toBe(id2)
  })

  it('deleteInstance clears probe state for the removed instance', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    useInstanceStore.getState().setProbing(id, true)
    useInstanceStore.getState().setProbeResult(id, false, undefined, 'unreachable')
    useInstanceStore.getState().deleteInstance(id)

    expect(useInstanceStore.getState().probing[id]).toBeUndefined()
    expect(useInstanceStore.getState().probeErrors[id]).toBeUndefined()
  })

  it('getInstance returns the matching instance or undefined', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    expect(useInstanceStore.getState().getInstance(id)?.name).toBe('a')
    expect(useInstanceStore.getState().getInstance('does-not-exist')).toBeUndefined()
  })

  it('reorderInstances reassigns sortOrder and sorts by the given order', () => {
    const id1 = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    const id2 = useInstanceStore.getState().addInstance(newInstanceData({ name: 'b' }))
    const id3 = useInstanceStore.getState().addInstance(newInstanceData({ name: 'c' }))

    useInstanceStore.getState().reorderInstances([id3, id2, id1])
    const instances = useInstanceStore.getState().instances
    expect(instances.map((i) => i.id)).toEqual([id3, id2, id1])
    expect(instances.map((i) => i.sortOrder)).toEqual([1, 2, 3])
  })
})

describe('instanceStore — importInstances', () => {
  it('merge mode keeps existing instances and adds new ones', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'existing' }))
    const result = useInstanceStore
      .getState()
      .importInstances(JSON.stringify([validImportItem()]), 'merge')
    expect(result).toEqual({ added: 1, skipped: 0, invalid: 0, parseError: false })
    expect(useInstanceStore.getState().instances).toHaveLength(2)
  })

  it('replace mode discards existing instances', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'existing' }))
    const result = useInstanceStore
      .getState()
      .importInstances(JSON.stringify([validImportItem()]), 'replace')
    expect(result).toEqual({ added: 1, skipped: 0, invalid: 0, parseError: false })
    const instances = useInstanceStore.getState().instances
    expect(instances).toHaveLength(1)
    expect(instances[0].id).toBe('imp-1')
  })

  it('deduplicates by id (skips items whose id already exists)', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'existing' }))
    const existingId = useInstanceStore.getState().instances[0].id
    const result = useInstanceStore
      .getState()
      .importInstances(
        JSON.stringify([validImportItem({ id: existingId, name: 'different-name' })]),
        'merge',
      )
    expect(result).toEqual({ added: 0, skipped: 1, invalid: 0, parseError: false })
  })

  it('deduplicates by name (skips items whose name already exists)', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'existing' }))
    const result = useInstanceStore
      .getState()
      .importInstances(
        JSON.stringify([validImportItem({ id: 'other-id', name: 'existing' })]),
        'merge',
      )
    expect(result).toEqual({ added: 0, skipped: 1, invalid: 0, parseError: false })
  })

  it('counts malformed entries (invalid baseUrl) as invalid, not skipped', () => {
    const result = useInstanceStore
      .getState()
      .importInstances(JSON.stringify([validImportItem({ baseUrl: 'not-a-url' })]), 'merge')
    expect(result).toEqual({ added: 0, skipped: 0, invalid: 1, parseError: false })
  })

  it('counts malformed entries missing the id as invalid', () => {
    const result = useInstanceStore
      .getState()
      .importInstances(JSON.stringify([{ name: 'x', baseUrl: 'http://x', secret: '' }]), 'merge')
    expect(result).toEqual({ added: 0, skipped: 0, invalid: 1, parseError: false })
  })

  it('counts malformed entries with an empty name as invalid', () => {
    const result = useInstanceStore
      .getState()
      .importInstances(JSON.stringify([validImportItem({ name: '' })]), 'merge')
    expect(result).toEqual({ added: 0, skipped: 0, invalid: 1, parseError: false })
  })

  it('non-array JSON is reported as a parse error', () => {
    expect(useInstanceStore.getState().importInstances('{"foo":"bar"}')).toEqual({
      added: 0,
      skipped: 0,
      invalid: 0,
      parseError: true,
    })
    expect(useInstanceStore.getState().importInstances('"hello"')).toEqual({
      added: 0,
      skipped: 0,
      invalid: 0,
      parseError: true,
    })
    expect(useInstanceStore.getState().importInstances('42')).toEqual({
      added: 0,
      skipped: 0,
      invalid: 0,
      parseError: true,
    })
  })

  it('unparseable JSON is reported as a parse error', () => {
    expect(useInstanceStore.getState().importInstances('{not valid json')).toEqual({
      added: 0,
      skipped: 0,
      invalid: 0,
      parseError: true,
    })
    // Nothing was touched.
    expect(useInstanceStore.getState().instances).toHaveLength(0)
  })

  it('rejects payloads with prototype-polluting keys as a parse error', () => {
    const result = useInstanceStore
      .getState()
      .importInstances('[{"id":"a","name":"a","baseUrl":"http://a","__proto__":{"x":1}}]')
    expect(result).toEqual({ added: 0, skipped: 0, invalid: 0, parseError: true })
    expect(useInstanceStore.getState().instances).toHaveLength(0)
  })

  it('imports multiple valid items in one call', () => {
    const result = useInstanceStore
      .getState()
      .importInstances(
        JSON.stringify([
          validImportItem({ id: 'a', name: 'a' }),
          validImportItem({ id: 'b', name: 'b' }),
        ]),
        'merge',
      )
    expect(result).toEqual({ added: 2, skipped: 0, invalid: 0, parseError: false })
  })

  it('counts added, duplicate-skipped and invalid items separately in a mixed batch', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'dup' }))
    const existingId = useInstanceStore.getState().instances[0].id
    const result = useInstanceStore.getState().importInstances(
      JSON.stringify([
        validImportItem({ id: 'a', name: 'a' }), // added
        validImportItem({ id: existingId, name: 'dup' }), // duplicate → skipped
        validImportItem({ id: 'b', name: 'b', baseUrl: 'bad' }), // malformed → invalid
      ]),
      'merge',
    )
    expect(result).toEqual({ added: 1, skipped: 1, invalid: 1, parseError: false })
    expect(useInstanceStore.getState().instances).toHaveLength(2)
  })
})

describe('instanceStore — exportInstances', () => {
  it('keeps probe data out of storage and both exports, and forgets protected information on auth failure', () => {
    const state = useInstanceStore.getState()
    const id = state.addInstance(newInstanceData({ name: 'plant', useProxy: 'direct' }))
    state.setProbeResult(id, true, { name: 'private-probe', version: 'internal' })
    state.updateInstance(id, { notes: 'site' })
    for (const text of [
      localStorage.getItem('corec_instances'),
      state.exportInstances(),
      state.exportInstances(true),
    ]) {
      expect(text).not.toContain('private-probe')
      expect(text).not.toContain('lastConnectedAt')
      expect(text).toContain('direct')
    }
    state.setProbeResult(id, false, undefined, 'unauthorized')
    expect(state.getInstance(id)?.lastKnownInfo).toBeUndefined()
    expect(state.getInstance(id)?.lastConnectedAt).toBeUndefined()
  })

  it('strips secrets by default', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    const exported = JSON.parse(useInstanceStore.getState().exportInstances()) as Array<
      Record<string, unknown>
    >
    expect(exported[0].secret).toBeUndefined()
  })

  it('includes secrets when explicitly requested', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'a', secret: 'keep-me' }))
    const exported = JSON.parse(useInstanceStore.getState().exportInstances(true)) as Array<
      Record<string, unknown>
    >
    expect(exported[0].secret).toBe('keep-me')
  })
})

describe('instanceStore — clearAll', () => {
  it('clears instances, probe state, and both storages', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'a', secret: 's1' }))
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'b', secret: 's2' }))
    expect(localStorage.getItem(STORAGE_KEY)).toBeTruthy()
    expect(sessionStorage.getItem(SECRETS_STORAGE_KEY)).toBeTruthy()

    useInstanceStore.getState().clearAll()

    expect(useInstanceStore.getState().instances).toHaveLength(0)
    expect(useInstanceStore.getState().probing).toEqual({})
    expect(useInstanceStore.getState().probeErrors).toEqual({})

    const localParsed = JSON.parse(localStorage.getItem(STORAGE_KEY) as string)
    expect(localParsed).toEqual([])
    expect(localStorage.getItem(SECRETS_STORAGE_KEY)).toBeNull()
    const secretsParsed = JSON.parse(sessionStorage.getItem(SECRETS_STORAGE_KEY) as string)
    expect(secretsParsed).toEqual({})
  })
})

describe('instanceStore — probe state', () => {
  it('setProbeResult ok=true clears the error and stamps lastConnectedAt/lastKnownInfo', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    const info = { name: 'CoreC', version: '1.0.0', status: 'ok' }

    useInstanceStore.getState().setProbeResult(id, true, info)

    const inst = useInstanceStore.getState().getInstance(id)
    expect(inst?.lastConnectedAt).toBeTruthy()
    expect(inst?.lastKnownInfo).toEqual(info)
    expect(useInstanceStore.getState().probeErrors[id]).toBeNull()
  })

  it('setProbeResult ok=false records the supplied failure kind', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    useInstanceStore.getState().setProbeResult(id, false, undefined, 'unauthorized')

    expect(useInstanceStore.getState().probeErrors[id]).toBe('unauthorized')
    expect(useInstanceStore.getState().getInstance(id)?.lastConnectedAt).toBeUndefined()
  })

  it("setProbeResult ok=false defaults the error to 'unreachable'", () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    useInstanceStore.getState().setProbeResult(id, false)

    expect(useInstanceStore.getState().probeErrors[id]).toBe('unreachable')
  })

  it('setProbing toggles the probing flag for an instance', () => {
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    useInstanceStore.getState().setProbing(id, true)
    expect(useInstanceStore.getState().probing[id]).toBe(true)
    useInstanceStore.getState().setProbing(id, false)
    expect(useInstanceStore.getState().probing[id]).toBe(false)
  })
})

describe('instanceStore — loadInstances resilience', () => {
  it('tolerates corrupted localStorage JSON without throwing', async () => {
    localStorage.setItem(STORAGE_KEY, '{not valid json')
    vi.resetModules()
    const { useInstanceStore: freshStore } = await import('@/stores/instanceStore')
    expect(freshStore.getState().instances).toEqual([])
  })

  it('tolerates non-array localStorage content without throwing', async () => {
    localStorage.setItem(STORAGE_KEY, '{"foo":"bar"}')
    vi.resetModules()
    const { useInstanceStore: freshStore } = await import('@/stores/instanceStore')
    expect(freshStore.getState().instances).toEqual([])
  })

  it('merges secrets back from localStorage on load', async () => {
    // Seed metadata (no secret) and a secret map in localStorage,
    // then reload the module so loadInstances() re-runs.
    const id = 'persisted-id'
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        {
          id,
          name: 'persisted',
          baseUrl: 'http://x:9090',
          sortOrder: 1,
          createdAt: '2024-01-01T00:00:00.000Z',
        },
      ]),
    )
    localStorage.setItem(SECRETS_STORAGE_KEY, JSON.stringify({ [id]: 'restored-secret' }))
    vi.resetModules()
    const { useInstanceStore: freshStore } = await import('@/stores/instanceStore')
    const instances = freshStore.getState().instances
    expect(instances).toHaveLength(1)
    expect(instances[0].id).toBe(id)
    expect(instances[0].secret).toBe('restored-secret')
    // The legacy long-lived copy is migrated into sessionStorage and removed.
    expect(localStorage.getItem(SECRETS_STORAGE_KEY)).toBeNull()
    expect(JSON.parse(sessionStorage.getItem(SECRETS_STORAGE_KEY) as string)[id]).toBe(
      'restored-secret',
    )
  })
})

describe('instanceStore — persist failure surfacing', () => {
  /** Make every localStorage write throw, like a full quota / private mode. */
  function breakLocalStorage() {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded', 'QuotaExceededError')
    })
  }

  it('flags persistFailed when the localStorage write throws on addInstance', () => {
    breakLocalStorage()
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))

    // The instance exists in memory…
    expect(useInstanceStore.getState().instances).toHaveLength(1)
    // …but the UI is told it could NOT be persisted (will be lost on refresh).
    expect(useInstanceStore.getState().persistFailed).toBe(true)
    // Nothing landed in storage.
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('clears persistFailed once a later write succeeds again', () => {
    breakLocalStorage()
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    expect(useInstanceStore.getState().persistFailed).toBe(true)

    vi.restoreAllMocks()
    useInstanceStore.getState().updateInstance(id, { name: 'a-fixed' })
    expect(useInstanceStore.getState().persistFailed).toBe(false)
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) as string) as Array<{
      name: string
    }>
    expect(parsed[0].name).toBe('a-fixed')
  })

  it('does not clear a failed storage warning when a background probe succeeds', () => {
    breakLocalStorage()
    const id = useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    useInstanceStore.getState().setProbeResult(id, true, { name: 'CoreC', version: '1' })
    expect(useInstanceStore.getState().persistFailed).toBe(true)
  })

  it('keeps persistFailed false on a healthy write', () => {
    useInstanceStore.getState().addInstance(newInstanceData({ name: 'a' }))
    expect(useInstanceStore.getState().persistFailed).toBe(false)
    expect(localStorage.getItem(STORAGE_KEY)).toBeTruthy()
  })
})
