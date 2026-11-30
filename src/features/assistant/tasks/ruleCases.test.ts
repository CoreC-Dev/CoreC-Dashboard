// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiTaskRequest } from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'

vi.mock('@/api/endpoints', () => ({ previewRulesBatch: vi.fn() }))
vi.mock('@/features/assistant/provider', () => ({
  streamChat: vi.fn(),
  estimateChatRequestBytes: vi.fn(() => 100),
}))

const provider: AssistantProvider = {
  name: 'local',
  baseUrl: 'http://127.0.0.1:9090/v1',
  model: 'test',
}
const request: AiTaskRequest = {
  taskId: 'rule-cases-1',
  kind: 'rule-cases',
  instanceId: 'instance-1',
  connectionId: 'http://127.0.0.1:9090',
  target: { kind: 'rule', name: 'draft' },
  instruction: 'value > 10',
  createdAt: '2026-11-29T00:00:00Z',
}
const draft = {
  cases: [
    {
      name: 'at threshold',
      point: {
        driver: 'plc-1',
        tag: 'temperature',
        value: 10,
        type: 'float64',
        quality: 0,
        timestamp: '2026-11-29T00:00:00Z',
      },
      expected: false,
      reason: 'boundary is exclusive',
    },
  ],
}

beforeEach(async () => {
  vi.resetModules()
})

describe('runRuleCases', () => {
  it('asks CoreC for the actual verdict and preserves the model expectation', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    const { previewRulesBatch } = await import('@/api/endpoints')
    vi.mocked(streamChat).mockResolvedValue({ content: JSON.stringify(draft), toolCalls: [] })
    vi.mocked(previewRulesBatch).mockResolvedValue({
      results: [{ index: 0, matched: false, expected: false, ok: true }],
      errors: 0,
    })
    const { runRuleCases } = await import('@/features/assistant/tasks/ruleCases')

    const result = await runRuleCases(request, provider, { signal: new AbortController().signal })

    expect(previewRulesBatch).toHaveBeenCalledWith('value > 10', [
      { point: draft.cases[0].point, expected: false },
    ])
    expect(result.cases[0].expected).toBe(false)
    expect(result.results[0].matched).toBe(false)
  })

  it('rejects malformed generated samples before calling the backend', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    const { previewRulesBatch } = await import('@/api/endpoints')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify({ cases: [{ point: { driver: 'x', tag: 'y', value: 1 } }] }),
      toolCalls: [],
    })
    const { runRuleCases } = await import('@/features/assistant/tasks/ruleCases')

    await expect(
      runRuleCases(request, provider, { signal: new AbortController().signal }),
    ).rejects.toThrow()
    expect(previewRulesBatch).not.toHaveBeenCalled()
  })

  it('does not accept more than twelve model cases', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    const { previewRulesBatch } = await import('@/api/endpoints')
    const cases = Array.from({ length: 13 }, (_, index) => ({
      ...draft.cases[0],
      name: String(index),
    }))
    vi.mocked(streamChat).mockResolvedValue({ content: JSON.stringify({ cases }), toolCalls: [] })
    const { runRuleCases } = await import('@/features/assistant/tasks/ruleCases')

    await expect(
      runRuleCases(request, provider, { signal: new AbortController().signal }),
    ).rejects.toThrow(/more than 12/)
    expect(previewRulesBatch).not.toHaveBeenCalled()
  })
})
