// @vitest-environment jsdom
// The hook owns the transcript rules the component only renders:
// a failed turn must land in `error` (not a half-written assistant bubble), and
// a write confirmation must pause the turn until a human answers. Both are
// invisible from the panel's JSX, so they are pinned here.
import { act, cleanup, configure, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getConnectionGeneration, setActiveConnection } from '@/api/activeConnection'
import { useAssistant } from '@/features/assistant/useAssistant'
import type { ProviderSendInfo } from '@/lib/aiEgress'
import { consumeSendGrant } from '@/lib/aiEgress'
import { useConnectionStore } from '@/stores/connectionStore'
import type { AssistantProvider } from '@/types/assistant'

configure({ asyncUtilTimeout: 4000 })

const provider: AssistantProvider = { name: 'p', baseUrl: 'http://llm.test/v1', model: 'm' }

/** Replaces the provider module's streamChat for one case. */
const streamChat = vi.fn()
vi.mock('@/features/assistant/provider', () => ({
  streamChat: (...args: unknown[]) => streamChat(...args),
  estimateChatRequestBytes: () => 100,
}))

/** Replaces the tool list so the confirm callback is observable. */
const assistantTools = vi.fn()
vi.mock('@/features/assistant/tools', () => ({
  assistantTools: (...args: unknown[]) => assistantTools(...args),
}))

const readTool = {
  name: 'list_drivers',
  description: 'list',
  schema: { type: 'object', properties: {}, required: [] },
  toolClass: 'read' as const,
  execute: vi.fn(async () => ({ content: '{"drivers":[]}', summary: '0 drivers' })),
}

beforeEach(() => {
  useConnectionStore.getState().setConnected(true)
  setActiveConnection({ instanceId: 'a', baseUrl: 'http://corec.test', secret: '' })
  localStorage.clear()
  streamChat.mockReset()
  assistantTools.mockReturnValue([readTool])
})

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.restoreAllMocks()
})

describe('useAssistant', () => {
  it('appends the user message then the assistant answer', async () => {
    streamChat.mockImplementationOnce(
      async (_p: AssistantProvider, _h: unknown, _t: unknown, onDelta: (d: string) => void) => {
        onDelta('3 ')
        onDelta('drivers.')
        return {
          content: '3 drivers.',
          toolCalls: [],
          messages: [{ role: 'assistant', content: '3 drivers.' }],
        }
      },
    )

    const { result } = renderHook(() => useAssistant(provider, false))
    await act(async () => {
      await result.current.send('  how many?  ')
    })

    await waitFor(() => expect(result.current.entries).toHaveLength(2))
    expect(result.current.entries[0]).toEqual({ role: 'user', text: 'how many?' })
    expect(result.current.entries[1].text).toBe('3 drivers.')
    expect(result.current.streaming).toBe(false)
  })

  it('surfaces a provider failure as error and does not keep a half turn', async () => {
    streamChat.mockRejectedValueOnce(new Error('401 invalid key'))

    const { result } = renderHook(() => useAssistant(provider, false))
    await act(async () => {
      await result.current.send('hi')
    })

    await waitFor(() => expect(result.current.error).toBe('401 invalid key'))
    expect(result.current.streaming).toBe(false)
    expect(result.current.draft).toBe('')
  })

  it('ignores an empty message', async () => {
    const { result } = renderHook(() => useAssistant(provider, false))
    await act(async () => {
      await result.current.send('   ')
    })
    expect(streamChat).not.toHaveBeenCalled()
    expect(result.current.entries).toHaveLength(0)
  })

  it('passes allowWrite through to the tool list on each send', async () => {
    streamChat.mockResolvedValueOnce({ content: 'ok', toolCalls: [], messages: [] })

    const { result } = renderHook(() => useAssistant(provider, true))
    await act(async () => {
      await result.current.send('hi')
    })

    expect(assistantTools).toHaveBeenCalledWith(true)
  })

  it.each(['approve', 'decline', 'stop'] as const)(
    'resolves external-host approval on %s',
    async (action) => {
      streamChat.mockImplementationOnce(
        async (
          _p,
          _history,
          _tools,
          _delta,
          signal: AbortSignal,
          options: {
            beforeSend: (
              info: ProviderSendInfo,
              signal: AbortSignal,
            ) => Promise<import('@/lib/aiEgress').SendGrant>
          },
        ) => {
          const grant = await options.beforeSend(
            { host: 'llm.test', external: true, requestBytes: 123 },
            signal,
          )
          expect(consumeSendGrant(grant)).toBe(true)
          expect(consumeSendGrant(grant)).toBe(false)
          return { content: 'approved', toolCalls: [] }
        },
      )
      const { result } = renderHook(() => useAssistant(provider, false, 'a'))
      let pending: Promise<void> | undefined
      act(() => {
        pending = result.current.send('synthetic question')
      })
      await waitFor(() =>
        expect(result.current.pendingEgress).toMatchObject({ host: 'llm.test', bytes: 123 }),
      )
      await act(async () => {
        if (action === 'stop') result.current.stop()
        else result.current.answerEgress(action === 'approve' ? 'once' : false)
        await pending
      })
      expect(result.current.pendingEgress).toBeNull()
      expect(result.current.streaming).toBe(false)
      expect(result.current.entries.length).toBe(action === 'approve' ? 2 : 0)
      expect(result.current.error).toBeNull()
    },
  )

  it('refuses an approval across an identical reconnect', async () => {
    streamChat.mockImplementationOnce(async (_p, _history, _tools, _delta, signal, options) => {
      await options.beforeSend({ host: 'llm.test', external: true, requestBytes: 100 }, signal)
      return { content: 'must not send', toolCalls: [] }
    })
    const { result } = renderHook(() => useAssistant(provider, false))
    let pending: Promise<void> | undefined
    act(() => {
      pending = result.current.send('question')
    })
    await waitFor(() => expect(result.current.pendingEgress).toBeTruthy())
    const generation = getConnectionGeneration()
    setActiveConnection({ instanceId: 'a', baseUrl: 'http://corec.test', secret: '' })
    expect(getConnectionGeneration()).not.toBe(generation)
    await act(async () => {
      result.current.answerEgress('once')
      await pending
    })
    expect(result.current.pendingEgress).toBeNull()
    expect(result.current.entries).toEqual([])
  })

  it('aborts and clears history when the instance changes, ignoring a late old answer', async () => {
    let release: (() => void) | undefined
    let oldSignal: AbortSignal | undefined
    streamChat.mockImplementationOnce(async (_p, _history, _tools, _delta, signal: AbortSignal) => {
      oldSignal = signal
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { content: 'old instance answer', toolCalls: [] }
    })
    const { result, rerender } = renderHook(({ id }) => useAssistant(provider, false, id), {
      initialProps: { id: 'a' },
    })
    let pending: Promise<void> | undefined
    act(() => {
      pending = result.current.send('old question')
    })
    rerender({ id: 'b' })
    expect(oldSignal?.aborted).toBe(true)
    await act(async () => {
      release?.()
      await pending
    })
    expect(result.current.entries).toEqual([])
    expect(result.current.streaming).toBe(false)
  })
})
