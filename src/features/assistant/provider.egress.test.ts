// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { streamChat } from '@/features/assistant/provider'
import { allowHost, revokeHost } from '@/lib/aiEgress'
import type { AssistantProvider } from '@/types/assistant'

const provider: AssistantProvider = {
  name: 'test',
  baseUrl: 'https://llm.example/v1',
  model: 'test-model',
  apiKey: 'synthetic-api-key',
}

const hostStorage = new Map<string, string>()

beforeEach(() => {
  hostStorage.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => hostStorage.get(key) ?? null,
    setItem: (key: string, value: string) => hostStorage.set(key, value),
    removeItem: (key: string) => hostStorage.delete(key),
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('streamChat external-host approval boundary', () => {
  it('rechecks an already-approved host after the asynchronous pre-send boundary', async () => {
    allowHost('llm.example')
    let releaseBoundary: (() => void) | undefined
    let enteredBoundary: (() => void) | undefined
    const boundary = new Promise<void>((resolve) => {
      releaseBoundary = resolve
    })
    const entered = new Promise<void>((resolve) => {
      enteredBoundary = resolve
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    const pending = streamChat(
      provider,
      [{ role: 'user', content: 'synthetic request' }],
      [],
      () => {},
      new AbortController().signal,
      {
        beforeSend: async () => {
          enteredBoundary?.()
          await boundary
          return undefined
        },
      },
    )

    await entered
    revokeHost('llm.example')
    releaseBoundary?.()

    await expect(pending).rejects.toThrow(/host is not approved/i)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
