// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { previewRulesBatch } from '@/api/endpoints'
import { streamChat } from '@/features/assistant/provider'
import { runRuleCases } from '@/features/assistant/tasks/ruleCases'
import type { AiTaskRequest } from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'
import { DATA_TYPES } from '@/types/config'

vi.mock('@/api/endpoints', () => ({ previewRulesBatch: vi.fn() }))
vi.mock('@/features/assistant/provider', () => ({ streamChat: vi.fn() }))

const provider: AssistantProvider = {
  name: 'local',
  baseUrl: 'http://127.0.0.1:9090/v1',
  model: 'test',
}
const site = { instanceId: 'instance-1', baseUrl: 'http://127.0.0.1:9090', secret: 'fixture' }
const match = `  value > 10${' '.repeat(1990)}&& value < 20  \n`
const request: AiTaskRequest = {
  taskId: 'rule-cases-1',
  kind: 'rule-cases',
  instanceId: site.instanceId,
  connectionId: site.baseUrl,
  target: { kind: 'rule', name: 'draft' },
  ruleExpression: match,
  instruction: 'obsolete prefix',
  createdAt: '2026-11-29T00:00:00Z',
}
const point = {
  driver: 'plc-1',
  device: 'line 1',
  group: 'temperature',
  tag: 'temp',
  value: 30,
  type: 'float64',
  quality: 0,
  timestamp: '2026-11-29T00:00:00Z',
}
const sample = { name: 'outside', point, expected: false, reason: 'above upper threshold' }
const content = JSON.stringify({ cases: [sample] })
function run(params = request) {
  return runRuleCases(params, provider, { signal: new AbortController().signal })
}

beforeEach(() => {
  setActiveConnection(site)
  vi.mocked(streamChat).mockResolvedValue({ content, toolCalls: [] })
  vi.mocked(previewRulesBatch).mockResolvedValue({
    results: [{ index: 0, matched: false, ok: true }],
    errors: 0,
  })
})
afterEach(() => {
  setActiveConnection(null)
  vi.resetAllMocks()
})

describe('runRuleCases', () => {
  it('sends the full expression, never the instruction or model prediction, and delegates egress to streamChat', async () => {
    const beforeSend = vi.fn()
    const signal = new AbortController().signal
    const result = await runRuleCases(request, provider, { signal, beforeSend })
    expect(streamChat).toHaveBeenCalledExactlyOnceWith(
      provider,
      expect.any(Array),
      [],
      expect.any(Function),
      signal,
      {
        beforeSend,
        kind: 'rule-cases',
        taskId: request.taskId,
        categories: ['target', 'rule_expression'],
      },
    )
    const [system, user] = vi.mocked(streamChat).mock.calls[0][1]
    expect(system.content).toContain(DATA_TYPES.join(', '))
    expect(JSON.parse(user.content)).toEqual({ match, target: request.target })
    expect(previewRulesBatch).toHaveBeenCalledExactlyOnceWith(match, [{ point }])
    expect(result.match).toBe(match)
    expect(result.cases[0]).not.toHaveProperty('expected')
    expect(result.predictions).toEqual([false])
    expect(result.results[0].matched).toBe(false)
  })

  it.each([undefined, '', '  \n', '测'.repeat(5462), '\uD800'])(
    'rejects invalid expression %# before provider or preview',
    async (ruleExpression) => {
      await expect(run({ ...request, ruleExpression })).rejects.toThrow()
      expect(streamChat).not.toHaveBeenCalled()
      expect(previewRulesBatch).not.toHaveBeenCalled()
    },
  )

  it.each([
    { type: 'uint8', value: 256 },
    { type: 'int8', value: -129 },
    { type: 'uint16', value: -1 },
    { type: 'int64', value: '1' },
    { type: 'int', value: 1 },
    { type: 'uint', value: 1 },
    { type: 'float32', value: 4e38 },
    { type: 'float32', value: 1e-48 },
    { type: 'bool', value: 1 },
    { type: 'bytes', value: 'aA' },
    { type: 'string', value: false },
    { value: null },
    { quality: 3 },
    { timestamp: '2026-02-29T01:20:00Z' },
    { device: 2 },
    { type: 1 },
    { timestamp: undefined },
    { driver: undefined },
    { other: 1 },
  ])('rejects an entire batch when a model point is invalid: %j', async (fields) => {
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify({ cases: [sample, { point: { ...point, ...fields } }] }),
      toolCalls: [],
    })
    await expect(run()).rejects.toThrow()
    expect(previewRulesBatch).not.toHaveBeenCalled()
  })

  it.each([
    JSON.stringify({ cases: Array(13).fill(sample) }),
    JSON.stringify({ cases: [{ ...sample, expected: 'false' }] }),
    content.replace('"value":30', '"value":1e-400'),
    content.replace('"value":30', '"value":256,"value":0'),
    content.replace('"value":30', '"value":1.0').replace('float64', 'int16'),
    content.replace('"value":30', '"value":9007199254740993').replace('float64', 'uint64'),
    `${content} trailing`,
  ])('rejects invalid raw draft %# before dispatch', async (raw) => {
    vi.mocked(streamChat).mockResolvedValue({ content: raw, toolCalls: [] })
    await expect(run()).rejects.toThrow()
    expect(previewRulesBatch).not.toHaveBeenCalled()
  })

  it('does not preview after cancellation or reconnection to the same URL', async () => {
    const abort = new AbortController()
    vi.mocked(streamChat).mockImplementationOnce(async () => {
      abort.abort()
      return { content, toolCalls: [] }
    })
    await expect(runRuleCases(request, provider, { signal: abort.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    vi.mocked(streamChat).mockImplementationOnce(async () => {
      setActiveConnection(site)
      return { content, toolCalls: [] }
    })
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    expect(previewRulesBatch).not.toHaveBeenCalled()
  })

  it('refuses a wrong site before provider dispatch and ignores stale preview responses', async () => {
    await expect(run({ ...request, instanceId: 'other' })).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(streamChat).not.toHaveBeenCalled()
    vi.mocked(previewRulesBatch).mockImplementationOnce(async () => {
      setActiveConnection(null)
      return { results: [{ index: 0, matched: true, ok: true }], errors: 0 }
    })
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('keeps validated samples for a model-free retry after a preview transport failure', async () => {
    vi.mocked(previewRulesBatch).mockRejectedValueOnce(new TypeError('offline'))
    const result = await run()
    expect(result.previewFailed).toBe(true)
    expect(result.results).toEqual([])
    expect(result.cases[0].point).toEqual(point)
    expect(streamChat).toHaveBeenCalledTimes(1)
  })

  it('rejects an engine response that substitutes an expectation', async () => {
    vi.mocked(previewRulesBatch).mockResolvedValueOnce({
      results: [{ index: 0, matched: false, expected: false, ok: true }],
      errors: 0,
    })
    await expect(run()).rejects.toThrow('Preview response does not match submitted cases')
  })
})
