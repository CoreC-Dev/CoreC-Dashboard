import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequestId } from '@/lib/randomId'

afterEach(() => vi.unstubAllGlobals())

describe('createRequestId', () => {
  it('uses randomUUID when available', () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'uuid-from-web-crypto' })
    expect(createRequestId()).toBe('uuid-from-web-crypto')
  })

  it('uses getRandomValues when randomUUID is unavailable', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(0)
        return bytes
      },
    })
    expect(createRequestId()).toBe('00000000-0000-4000-8000-000000000000')
  })

  it('falls back when randomUUID exists but the browser denies it', () => {
    vi.stubGlobal('crypto', {
      randomUUID: () => {
        throw new TypeError('unavailable')
      },
      getRandomValues: (bytes: Uint8Array) => bytes.fill(255),
    })
    expect(createRequestId()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
  })

  it('still creates distinct non-secret IDs when Web Crypto is unavailable', () => {
    vi.stubGlobal('crypto', {})
    const first = createRequestId()
    const second = createRequestId()
    expect(first).not.toBe(second)
    expect(first).toMatch(/^local-/)
  })
})
