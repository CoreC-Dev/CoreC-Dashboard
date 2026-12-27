// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { streamChat } from '@/features/assistant/provider'
import { loadEgressLog, modelGrantEpoch, revokeModelGrants } from '@/lib/aiEgress'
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
  it('rechecks task authorization after the asynchronous pre-send boundary', async () => {
    const epoch = modelGrantEpoch()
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
          return { consume: () => modelGrantEpoch() === epoch }
        },
      },
    )

    await entered
    revokeModelGrants()
    releaseBoundary?.()

    await expect(pending).rejects.toThrow(/not approved/i)
    expect(loadEgressLog()).toMatchObject([{ status: 'not_sent', host: 'llm.example' }])
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
