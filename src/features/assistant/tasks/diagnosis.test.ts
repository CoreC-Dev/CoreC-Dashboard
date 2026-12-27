// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadEgressLog } from '@/lib/aiEgress'
import type { AiTaskRequest } from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'

vi.mock('@/api/endpoints', () => ({
  getDiagnosticsSnapshot: vi.fn(),
}))

vi.mock('@/features/assistant/provider', () => ({
  streamChat: vi.fn(),
  estimateChatRequestBytes: vi.fn(() => 100),
}))

const provider: AssistantProvider = {
  name: 'test',
  baseUrl: 'http://127.0.0.1:8000/v1',
  model: 'test-model',
}

function request(): AiTaskRequest {
  return {
    taskId: 't1',
    kind: 'diagnose',
    instanceId: 'i1',
    connectionId: 'c1',
    target: { kind: 'driver', name: 'plc2' },
    createdAt: '2026-11-29T05:00:00Z',
  }
}

const snapshot = {
  schema_version: '1',
  captured_at: '2026-11-29T05:00:00Z',
  subjects: [{ kind: 'driver', name: 'plc2', state: 'error' }],
  evidence: [
    {
      id: 'ev-1',
      kind: 'driver_status',
      subject: 'plc2',
      captured_at: 't',
      values: { state: 'error' },
    },
    {
      id: 'ev-2',
      kind: 'tag_value',
      subject: 'plc2/temp',
      captured_at: 't',
      values: { stale: true },
    },
  ],
  unavailable: [],
  truncated: false,
}

const validDiagnosis = {
  focus: [
    { id: 'ev-1', check: 'connection' as const },
    { id: 'ev-2', check: 'quality' as const },
  ],
}

beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  const endpoints = await import('@/api/endpoints')
  vi.mocked(endpoints.getDiagnosticsSnapshot).mockResolvedValue(snapshot)
})

async function load() {
  return import('@/features/assistant/tasks/diagnosis')
}

describe('runDiagnosis', () => {
  it('sends scoped route evidence and its interpretation in diagnosis and follow-ups', async () => {
    const { getDiagnosticsSnapshot } = await import('@/api/endpoints')
    const { streamChat } = await import('@/features/assistant/provider')
    const { runDiagnosis, runFollowUp } = await load()
    const target = { kind: 'transport' as const, name: 'mqtt1' }
    const window = { since: '2026-11-29T04:50:00Z', until: snapshot.captured_at }
    const task = { ...request(), target, window }
    const delivery = {
      since: '2026-11-28T00:00:00Z',
      fallback: 'backup',
      enqueued: 10,
      primary: 6,
      fallback_attempted: 4,
      fallback_delivered: 3,
      buffered: 1,
      replayed: 20,
      dropped: 0,
      events: [{ at: '2026-11-29T04:55:00Z', kind: 'fallback_delivered', points: 3 }],
    }
    const evidence = [
      {
        id: 'ev-1',
        kind: 'transport_status',
        subject: target.name,
        captured_at: snapshot.captured_at,
        values: { state: 'error', delivery },
      },
    ]
    vi.mocked(getDiagnosticsSnapshot).mockResolvedValue({
      ...snapshot,
      window,
      subjects: [target],
      evidence,
    })
    const check = { focus: [{ id: 'ev-1', check: 'delivery' }] }
    vi.mocked(streamChat).mockResolvedValue({ content: JSON.stringify(check), toolCalls: [] })
    const options = { signal: new AbortController().signal }
    const result = await runDiagnosis(task, provider, options)
    expect(getDiagnosticsSnapshot).toHaveBeenCalledWith({ transport: 'mqtt1', ...window })
    expect(result.diagnosis).toEqual(check)
    await expect(
      runFollowUp({ request: task, result }, 'How many reached backup?', provider, options),
    ).resolves.toEqual(check)
    expect(streamChat).toHaveBeenCalledTimes(2)
    for (const [, messages] of vi.mocked(streamChat).mock.calls) {
      expect(JSON.parse(messages[1].content)).toMatchObject({ target, window, evidence })
      for (const rule of [
        'cumulative points per primary route',
        'not pending',
        'earlier sessions',
        'coalesced',
        'zero loss',
        'fallback_attempted is not success',
      ]) {
        expect(messages[0].content).toContain(rule)
      }
    }
  })

  it.each([
    { focus: [{ id: 'ev-99', check: 'quality' }] },
    { focus: [{ id: 'ev-1', check: 'delivery' }] },
    { focus: [validDiagnosis.focus[0], validDiagnosis.focus[0]] },
    { focus: validDiagnosis.focus, summary: 'plc3 is offline' },
    { focus: [{ id: 'ev-1', check: 'connection', subject: 'plc3' }] },
    { facts: [{ statement: 'plc3 is offline', evidence_ids: ['ev-1'] }] },
  ])('rejects unsupported assertions in diagnosis and follow-ups: %j', async (payload) => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({ content: JSON.stringify(payload), toolCalls: [] })
    const { runDiagnosis, runFollowUp } = await load()
    const options = { signal: new AbortController().signal }
    const result = await runDiagnosis(request(), provider, options)
    expect(result).toMatchObject({ diagnosis: null, failure: 'invalid_model_output', snapshot })
    await expect(
      runFollowUp(
        { request: request(), result: { snapshot, diagnosis: validDiagnosis } },
        'why?',
        provider,
        options,
      ),
    ).rejects.toThrow('Invalid evidence selection')
  })

  it('does not auto-repair; an explicit model retry uses the same evidence', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat)
      .mockResolvedValueOnce({ content: 'not json at all', toolCalls: [] })
      .mockResolvedValueOnce({ content: JSON.stringify(validDiagnosis), toolCalls: [] })
    const { runDiagnosis } = await load()

    const first = await runDiagnosis(request(), provider, { signal: new AbortController().signal })
    expect(first.failure).toBe('invalid_model_output')
    expect(streamChat).toHaveBeenCalledTimes(1)
    const { getDiagnosticsSnapshot } = await import('@/api/endpoints')
    const count = vi.mocked(getDiagnosticsSnapshot).mock.calls.length
    const result = await runDiagnosis(request(), provider, {
      signal: new AbortController().signal,
      snapshot: first.snapshot,
    })
    expect(getDiagnosticsSnapshot).toHaveBeenCalledTimes(count)
    expect(streamChat).toHaveBeenCalledTimes(2)
    expect(vi.mocked(streamChat).mock.calls[0][1]).toEqual(vi.mocked(streamChat).mock.calls[1][1])
    expect(result.diagnosis).toEqual(validDiagnosis)
  })

  it('retains the bounded snapshot when the response is unusable', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({ content: '{"summary": 42}', toolCalls: [] })
    const { runDiagnosis } = await load()

    const result = await runDiagnosis(request(), provider, { signal: new AbortController().signal })
    expect(result.diagnosis).toBeNull()
    expect(result.failure).toBe('invalid_model_output')
    expect(result.snapshot.evidence).toHaveLength(2)
  })

  it('keeps the captured evidence when the model request fails, but propagates cancellation', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockRejectedValue(new Error('model offline'))
    const { runDiagnosis } = await load()
    const result = await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    expect(result).toMatchObject({ diagnosis: null, failure: 'model_request_failed' })
    expect(result.snapshot.evidence).toHaveLength(2)

    const controller = new AbortController()
    controller.abort()
    await expect(
      runDiagnosis(request(), provider, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    vi.mocked(streamChat).mockRejectedValue(new DOMException('cancelled', 'AbortError'))
    await expect(
      runDiagnosis(request(), provider, { signal: new AbortController().signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('keeps target-status evidence ahead of unknown evidence when the prompt must be trimmed', async () => {
    const endpoints = await import('@/api/endpoints')
    vi.mocked(endpoints.getDiagnosticsSnapshot).mockResolvedValue({
      ...snapshot,
      evidence: [
        {
          id: 'ev-log',
          kind: 'logs',
          subject: 'plc2',
          captured_at: 't',
          values: { text: 'x'.repeat(100_000) },
        },
        ...snapshot.evidence,
      ],
    })
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({ content: 'not json', toolCalls: [] })
    const { runDiagnosis } = await load()
    await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    const prompt = vi.mocked(streamChat).mock.calls[0][1][1].content
    expect(prompt).toContain('ev-1')
    expect(prompt).not.toContain('ev-log')
  })

  it('sends only the last two questions and source-bound selections', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify(validDiagnosis),
      toolCalls: [],
    })
    const { runFollowUp } = await load()
    const result = await runFollowUp(
      {
        request: request(),
        result: { diagnosis: validDiagnosis, snapshot },
        answers: [
          { question: 'old question', answer: validDiagnosis },
          { question: 'recent one', answer: validDiagnosis },
          { question: 'recent two', answer: validDiagnosis },
        ],
      },
      'why?',
      provider,
      { signal: new AbortController().signal },
    )
    expect(result).toEqual(validDiagnosis)
    const sent = vi.mocked(streamChat).mock.calls[0][1][1].content
    expect(sent).toContain('recent one')
    expect(sent).toContain('recent two')
    expect(sent).not.toContain('old question')
  })

  it('keeps the provider as the sole recorder of actual request attempts', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify(validDiagnosis),
      toolCalls: [],
    })
    const { runDiagnosis } = await load()

    await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    expect(loadEgressLog()).toEqual([])
    expect(vi.mocked(streamChat).mock.calls[0][5]).toMatchObject({
      kind: 'diagnose',
      taskId: 't1',
      categories: expect.arrayContaining(['driver_status']),
    })
  })
  it('collects without a provider and skips inference on absent, truncated or other targets', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    const { runDiagnosis } = await load()
    const opts = { signal: new AbortController().signal }
    for (const result of [
      await runDiagnosis(request(), undefined, opts),
      await runDiagnosis({ ...request(), evidenceOnly: true }, provider, opts),
    ])
      expect(result).toMatchObject({ diagnosis: null, snapshot })
    for (const patch of [{ subject: 'plc3' }, { truncated: true }, { scope: 'related' as const }]) {
      const result = await runDiagnosis(request(), provider, {
        ...opts,
        snapshot: { ...snapshot, evidence: [{ ...snapshot.evidence[0], ...patch }] },
      })
      expect(result.missingTarget).toBe(true)
    }
    expect(streamChat).not.toHaveBeenCalled()
  })
})
