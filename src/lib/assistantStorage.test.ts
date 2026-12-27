// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  loadProviders,
  loadSelectedProvider,
  saveProviders,
  saveSelectedProvider,
} from '@/lib/assistantStorage'

const provider = { name: 'local', model: 'm', baseUrl: 'https://gateway.test/v1' }
const secrets = { apiKey: 'fixture-key', headers: { 'X-Org': 'fixture-header' } }

function seed(list: unknown[], selected?: string) {
  localStorage.setItem('corec_ai_providers', JSON.stringify(list))
  if (selected) localStorage.setItem('corec_ai_selected', selected)
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

describe('provider identity', () => {
  it('migrates an unambiguous legacy name once and moves both credentials out of localStorage', () => {
    seed([{ ...provider, ...secrets, timeoutMs: 1234 }], provider.name)
    const selected = loadSelectedProvider()
    expect(selected).toMatchObject({
      ...provider,
      ...secrets,
      timeoutMs: 1234,
      id: expect.any(String),
    })
    expect(selected?.id).not.toBe(provider.name)
    expect(localStorage.getItem('corec_ai_selected')).toBe(selected?.id)
    expect(JSON.stringify(localStorage)).not.toMatch(/apiKey|headers|fixture-/)
    expect(loadProviders()).toEqual([selected])
    sessionStorage.clear()
    expect(loadSelectedProvider()).toEqual({ ...provider, timeoutMs: 1234, id: selected?.id })
  })

  it('does not select the first provider for absent, ambiguous or unknown selections', () => {
    seed([provider, { ...provider, model: 'other' }], provider.name)
    const [a, b] = loadProviders()
    expect(a.id).toBeTruthy()
    expect(a.id).not.toBe(b.id)
    expect(localStorage.getItem('corec_ai_selected')).toBeNull()
    expect(loadSelectedProvider()).toBeNull()
    saveProviders([b])
    expect(loadSelectedProvider()).toBeNull()
    saveSelectedProvider('missing')
    expect(loadSelectedProvider()).toBeNull()
  })

  it('does not confuse an old name with the ID of another provider in a mixed list', () => {
    seed([provider, { ...provider, id: provider.name, name: 'other' }], provider.name)
    expect(loadSelectedProvider()).toBeNull()
    expect(localStorage.getItem('corec_ai_selected')).toBeNull()
    expect(loadProviders()).toHaveLength(2)
  })

  it('does not use a half-migrated provider and can retry when storage recovers', () => {
    seed([{ ...provider, ...secrets }], provider.name)
    const write = Storage.prototype.setItem
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === 'corec_ai_providers') throw new DOMException('Full', 'QuotaExceededError')
      write.call(this, key, value)
    })
    expect(loadSelectedProvider()).toBeNull()
    expect(localStorage.getItem('corec_ai_selected')).toBe(provider.name)
    expect(sessionStorage.length).toBe(0)
    blocked.mockRestore()
    expect(loadSelectedProvider()).toMatchObject({ ...provider, ...secrets })
    expect(JSON.stringify(localStorage)).not.toMatch(/fixture-/)
  })

  it('keeps an explicit ID through rename and reordering; never falls back to a name on removal', () => {
    const [a, b] = saveProviders([provider, { ...provider, ...secrets }])
    expect(loadSelectedProvider()).toBeNull()
    saveSelectedProvider(b.id!)
    const renamed = { ...b, name: 'second' }
    saveProviders([renamed, a])
    expect(loadSelectedProvider()).toEqual(renamed)
    saveProviders([{ ...a, name: b.id! }])
    expect(loadSelectedProvider()).toBeNull()
    expect(localStorage.getItem('corec_ai_selected')).toBeNull()
    expect(JSON.stringify(sessionStorage)).not.toContain('fixture-')
  })

  it('does not reuse a duplicated ID or share its credentials', () => {
    const [a] = saveProviders([{ ...provider, ...secrets }])
    seed(
      [
        { ...provider, id: a.id },
        { ...provider, id: a.id, model: 'other' },
      ],
      a.id,
    )
    expect(loadSelectedProvider()).toBeNull()
    const [b, c] = loadProviders()
    expect(new Set([a.id, b.id, c.id]).size).toBe(3)
    expect([b.apiKey, c.headers]).toEqual([undefined, undefined])
  })

  it('never transfers credentials or selection from a malformed duplicate to the remaining row', () => {
    const [a] = saveProviders([{ ...provider, ...secrets }])
    seed([{ id: a.id }, { ...provider, id: a.id, model: 'other' }], a.id)
    expect(loadSelectedProvider()).toBeNull()
    const [b] = loadProviders()
    expect(b.id).not.toBe(a.id)
    expect(b.apiKey).toBeUndefined()
    expect(b.headers).toBeUndefined()
    expect(JSON.stringify(sessionStorage)).not.toContain('fixture-')
  })

  it('does not turn malformed storage into a usable selection', () => {
    seed([null, { ...provider, headers: { bad: 3 } }, provider], provider.name)
    expect(loadSelectedProvider()).toBeNull()
    expect(loadProviders()).toHaveLength(1)
    localStorage.setItem('corec_ai_providers', '{')
    expect(loadProviders()).toEqual([])
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Unavailable')
    })
    expect(loadSelectedProvider()).toBeNull()
  })
})

describe('provider credentials', () => {
  it('persists only opted-in keys and headers; opting back out and deleting purge old copies', () => {
    const [a, b] = saveProviders([
      { ...provider, ...secrets },
      {
        ...provider,
        apiKey: 'remember-key',
        headers: { Org: 'remember-header' },
        persistSecrets: true,
      },
    ])
    expect(JSON.stringify(localStorage)).not.toMatch(/fixture-key|fixture-header/)
    expect(JSON.stringify(sessionStorage)).toContain('fixture-key')
    expect(JSON.stringify(sessionStorage)).toContain('fixture-header')
    expect(loadProviders()).toEqual([a, b])
    sessionStorage.clear()
    expect(loadProviders()).toEqual([{ ...provider, id: a.id }, b])
    saveProviders([{ ...b, persistSecrets: false }])
    expect(JSON.stringify(localStorage)).not.toMatch(/remember-key|remember-header/)
    expect(loadProviders()[0].headers).toEqual(b.headers)
    saveProviders([])
    expect(JSON.stringify(sessionStorage)).not.toContain('remember-')
    expect(loadProviders()).toEqual([])
  })

  it('keeps session keys separate even when both display names and endpoints match', () => {
    const [a, b] = saveProviders([
      { ...provider, ...secrets },
      { ...provider, apiKey: 'other-key', headers: { 'X-Org': 'other-org' } },
    ])
    saveProviders([b, a])
    expect(loadProviders()).toEqual([b, a])
    saveProviders([a])
    expect(loadProviders()).toEqual([a])
    expect(JSON.stringify(sessionStorage)).not.toMatch(/other-key|other-org/)
  })

  it('never joins session credentials to a different endpoint edited in another tab', () => {
    const [a] = saveProviders([{ ...provider, ...secrets }])
    seed([{ ...provider, id: a.id, baseUrl: 'https://other.test/v1' }], a.id)
    expect(loadSelectedProvider()).toEqual({
      ...provider,
      id: a.id,
      baseUrl: 'https://other.test/v1',
    })
  })

  it('does not expose draft credentials or a changed selection on a failed metadata write', () => {
    const [a, b] = saveProviders([{ ...provider, ...secrets }, provider])
    saveSelectedProvider(a.id!)
    const write = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (key === 'corec_ai_providers') throw new DOMException('Full', 'QuotaExceededError')
      write.call(this, key, value)
    })
    expect(() => saveProviders([{ ...a, apiKey: 'draft-key' }, b], b.id!)).toThrow()
    expect(loadSelectedProvider()).toEqual(a)
    expect(loadProviders()).toEqual([a, b])
    expect(JSON.stringify(sessionStorage)).not.toContain('draft-key')
  })

  it('does not silently persist session keys when storage is blocked', () => {
    const write = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === sessionStorage) throw new DOMException('Blocked', 'SecurityError')
      write.call(this, key, value)
    })
    expect(() => saveProviders([{ ...provider, ...secrets }])).toThrow()
    expect(JSON.stringify(localStorage)).not.toContain('fixture-')
  })

  it.each(['https://u:p@example.test', 'https://example.test/?key=x', 'file:///v1', 'not a URL'])(
    'rejects invalid or credential-bearing metadata: %s',
    (baseUrl) => {
      expect(() => saveProviders([{ ...provider, baseUrl }])).toThrow()
      expect(loadProviders()).toEqual([])
    },
  )
})
