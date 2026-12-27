import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantProvider } from '@/types/assistant'

const provider: AssistantProvider = { name: 't', baseUrl: 'http://llm.test/v1', model: 'm' }

/**
 * importRuntime loads runtime with a stubbed provider module. Two guarantees
 * live only in runtime and cannot be observed from outside a mild fake:
 *  - the step budget stops a tool-calling model instead of looping forever;
 *  - a write-class tool ends the question at its separate receipt without a
 *    second model round, even if more actions were proposed.
 */
async function importRuntime(
  turnFactory: () => {
    content: string
    toolCalls: { id: string; name: string; arguments: string }[]
  },
) {
  vi.resetModules()
  vi.doMock('@/features/assistant/provider', () => ({
    streamChat: vi.fn(async () => turnFactory()),
    estimateChatRequestBytes: vi.fn(() => 100),
  }))
  const { useConnectionStore } = await import('@/stores/connectionStore')
  useConnectionStore.getState().setConnected(true)
  const { setActiveConnection } = await import('@/api/activeConnection')
  setActiveConnection({ instanceId: 'test', baseUrl: 'http://corec.test', secret: '' })
  return import('@/features/assistant/runtime')
}

function tool(name: string): {
  name: string
  description: string
  schema: Record<string, unknown>
  toolClass: 'read' | 'write'
  inspect: () => Promise<Record<string, unknown>>
  execute: (a: Record<string, unknown>) => Promise<{ content: string }>
} {
  return {
    name,
    description: name,
    schema: { type: 'object', properties: {}, required: [] },
    toolClass: ['write_tag', 'pause_driver', 'resume_driver', 'ack_alert'].includes(name)
      ? 'write'
      : 'read',
    inspect: async () => ({ name }),
    execute: vi.fn(async () => ({ content: '{"ok":true}' })),
  }
}

const signal = () => new AbortController().signal

afterEach(() => {
  vi.doUnmock('@/features/assistant/provider')
  vi.restoreAllMocks()
})

describe('runTurn', () => {
  it('returns prose without touching tools when the model does not call one', async () => {
    const { runTurn } = await importRuntime(() => ({ content: '3 drivers.', toolCalls: [] }))
    const tools = [tool('list_drivers')]

    const res = await runTurn(
      provider,
      [{ role: 'user', content: 'how many?' }],
      tools,
      {
        onDelta: () => {},
        confirm: async () => true,
      },
      signal(),
    )

    expect(res.text).toBe('3 drivers.')
    expect(res.unverified).toBe(true)
    expect(res.truncated).toBe(false)
    expect(tools[0].execute).not.toHaveBeenCalled()
  })

  it('executes a read-class tool without asking for confirmation', async () => {
    let call = 0
    const { runTurn } = await importRuntime(() => {
      call += 1
      return call === 1
        ? { content: '', toolCalls: [{ id: 'a', name: 'list_drivers', arguments: '{}' }] }
        : { content: 'there are 3', toolCalls: [] }
    })
    const confirm = vi.fn(async () => true)
    const tools = [tool('list_drivers')]

    const res = await runTurn(provider, [], tools, { onDelta: () => {}, confirm }, signal())

    expect(confirm).not.toHaveBeenCalled()
    expect(tools[0].execute).toHaveBeenCalledTimes(1)
    expect(res.text).toBe('there are 3')
    expect(res.unverified).toBe(true)
  })

  it('asks before a write tool and reports a refusal truthfully', async () => {
    let call = 0
    let toolMessage = ''
    const { runTurn } = await importRuntime(() => {
      call += 1
      return call === 1
        ? {
            content: '',
            toolCalls: ['w', 'w2'].map((id) => ({
              id,
              name: 'write_tag',
              arguments: '{"driver":"d","tag":"t"}',
            })),
          }
        : { content: '', toolCalls: [] }
    })
    const confirm = vi.fn(async () => false)
    const tools = [tool('write_tag')]

    const res = await runTurn(
      provider,
      [],
      tools,
      {
        onDelta: () => {},
        canWrite: () => true,
        confirm,
      },
      signal(),
    )

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(tools[0].execute).not.toHaveBeenCalled()
    toolMessage = res.messages.find((m) => m.role === 'tool')?.content ?? ''
    expect(res.controlReceipt).toBe(true)
    expect(call).toBe(1)
    expect(toolMessage).toContain('declined')
    expect(res.messages.find((m) => m.role === 'tool')?.toolError).toBeTruthy()
  })

  it('stops at the step budget instead of looping forever', async () => {
    // A model that always asks for one more tool call -- the pathological case.
    let call = 0
    const { runTurn } = await importRuntime(() => {
      call += 1
      return { content: '', toolCalls: [{ id: `c${call}`, name: 'list_drivers', arguments: '{}' }] }
    })
    const tools = [tool('list_drivers')]

    const res = await runTurn(
      provider,
      [],
      tools,
      { onDelta: () => {}, confirm: async () => true },
      signal(),
    )

    expect(res.truncated).toBe(true)
    expect(tools[0].execute).toHaveBeenCalledTimes(2)
    expect(call).toBe(3)
  })

  it('limits tool calls within a single model round and returns earlier observations', async () => {
    const { runTurn } = await importRuntime(() => ({
      content: '',
      toolCalls: Array.from({ length: 10 }, (_, i) => ({
        id: `c${i}`,
        name: 'driver_status',
        arguments: JSON.stringify({ name: `plc${i}` }),
      })),
    }))
    const read = tool('driver_status')
    const res = await runTurn(
      provider,
      [],
      [read],
      { onDelta: vi.fn(), confirm: vi.fn() },
      signal(),
    )
    expect(read.execute).toHaveBeenCalledTimes(8)
    expect(res.messages.filter((m) => m.role === 'tool')).toHaveLength(8)
    expect(res.truncated).toBe(true)
  })

  it('reports an unknown tool instead of throwing', async () => {
    let call = 0
    const { runTurn } = await importRuntime(() => {
      call += 1
      return call === 1
        ? { content: '', toolCalls: [{ id: 'x', name: 'no_such_tool', arguments: '{}' }] }
        : { content: 'done', toolCalls: [] }
    })

    const res = await runTurn(
      provider,
      [],
      [tool('list_drivers')],
      {
        onDelta: () => {},
        confirm: async () => true,
      },
      signal(),
    )

    const msg = res.messages.find((m) => m.role === 'tool')
    expect(msg?.toolError).toContain('unknown tool')
    expect(res.text).toBe('done')
  })

  it('checks cancellation between tools and after write approval', async () => {
    const controller = new AbortController()
    const { runTurn } = await importRuntime(() => ({
      content: '',
      toolCalls: [
        { id: 'first', name: 'list_drivers', arguments: '{}' },
        { id: 'second', name: 'write_tag', arguments: '{}' },
      ],
    }))
    const tools = [tool('list_drivers'), tool('write_tag')]
    vi.mocked(tools[0].execute).mockImplementationOnce(async () => {
      controller.abort()
      return { content: '{}' }
    })
    const confirm = vi.fn(async () => true)
    await runTurn(provider, [], tools, { onDelta: () => {}, confirm }, controller.signal)
    expect(confirm).not.toHaveBeenCalled()
    expect(tools[1].execute).not.toHaveBeenCalled()

    const secondController = new AbortController()
    const { runTurn: runWrite } = await importRuntime(() => ({
      content: '',
      toolCalls: [{ id: 'write', name: 'write_tag', arguments: '{}' }],
    }))
    await runWrite(
      provider,
      [],
      [tools[1]],
      {
        onDelta: () => {},
        canWrite: () => true,
        confirm: async () => {
          secondController.abort()
          return true
        },
      },
      secondController.signal,
    )
    expect(tools[1].execute).not.toHaveBeenCalled()
  })
})
