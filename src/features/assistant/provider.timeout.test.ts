// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamChat } from '@/features/assistant/provider'
import type { AssistantProvider } from '@/types/assistant'

const provider: AssistantProvider = {
  name: 'local',
  baseUrl: 'http://127.0.0.1/v1',
  model: 'm',
  timeoutMs: 100,
}
const send = (signal = new AbortController().signal) =>
  streamChat(provider, [{ role: 'user', content: 'synthetic' }], [], () => {}, signal, {
    beforeSend: async () => 'once' as const,
  })

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('provider request and stream deadline', () => {
  it('times out a hanging fetch and aborts its transport', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, options) => {
      signal = options?.signal as AbortSignal
      return new Promise(() => {})
    })
    const pending = send()
    const failure = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(100)
    await failure
    expect(signal?.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('times out a hanging SSE body and cancels the reader', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(new ReadableStream({ cancel }), { status: 200 }),
    )
    const pending = send()
    const failure = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
    await vi.advanceTimersByTimeAsync(100)
    await failure
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves caller abort semantics and clears its deadline', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}))
    const controller = new AbortController()
    const pending = send(controller.signal)
    const failure = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await vi.advanceTimersByTimeAsync(1)
    controller.abort()
    await failure
    expect(vi.getTimerCount()).toBe(0)
  })
})
