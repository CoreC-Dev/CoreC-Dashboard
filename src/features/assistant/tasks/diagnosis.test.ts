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
  summary: 'plc2 is disconnected',
  facts: [
    { statement: 'the driver is in error state', evidence_ids: ['ev-1'] },
    { statement: 'the last value is stale', evidence_ids: ['ev-2'] },
    { statement: 'the switch is broken', evidence_ids: ['ev-99'] },
  ],
  hypotheses: [
    {
      cause: 'network interruption',
      supporting: ['error state with reconnect attempts'],
      contradicting: [],
      confidence: 'medium' as const,
    },
  ],
  missing_evidence: [
    { what: 'switch port state', why_needed: 'rules out cabling', how_to_get: 'check the switch' },
  ],
  next_steps: [{ action: 'run a connectivity test', where: 'driver page' }],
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
    vi.mocked(streamChat)
      .mockResolvedValueOnce({ content: JSON.stringify(validDiagnosis), toolCalls: [] })
      .mockResolvedValueOnce({ content: 'Backup delivered 3 points ev-1.', toolCalls: [] })
    const options = { signal: new AbortController().signal }
    const result = await runDiagnosis(task, provider, options)
    expect(getDiagnosticsSnapshot).toHaveBeenCalledWith({ transport: 'mqtt1', ...window })
    await runFollowUp({ request: task, result }, 'How many reached backup?', provider, options)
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

  it('drops facts that cite no evidence in the snapshot', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify(validDiagnosis),
      toolCalls: [],
    })
    const { runDiagnosis } = await load()

    const result = await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    expect(result.diagnosis?.facts).toHaveLength(2)
    expect(result.unsupportedFacts).toBe(1)
    expect(result.snapshot.evidence).toHaveLength(2)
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
    expect(result.diagnosis?.summary).toContain('plc2')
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

  it('keeps only follow-up sentences citing known evidence ids and sends two prior answers', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: 'Known ev-1 is relevant. Unknown ev-99 should be removed.',
      toolCalls: [],
    })
    const { runFollowUp } = await load()
    const result = await runFollowUp(
      {
        request: request(),
        result: { diagnosis: validDiagnosis, snapshot, unsupportedFacts: 0 },
        answers: [
          { question: 'old', answer: 'old answer' },
          { question: 'recent one', answer: 'recent answer' },
          { question: 'recent two', answer: 'second recent answer' },
        ],
      },
      'why?',
      provider,
      { signal: new AbortController().signal },
    )
    expect(result).toBe('Known ev-1 is relevant.')
    const sent = vi.mocked(streamChat).mock.calls[0][1][1].content
    expect(sent).toContain('recent one')
    expect(sent).toContain('recent two')
    expect(sent).not.toContain('old answer')
  })

  it('records where the request went, never its content', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify(validDiagnosis),
      toolCalls: [],
    })
    const { runDiagnosis } = await load()

    await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    const log = loadEgressLog()
    expect(log).toHaveLength(1)
    expect(log[0].host).toBe('127.0.0.1')
    expect(log[0].status).toBe('sent')
    expect(JSON.stringify(log[0])).not.toContain('network interruption')
  })
})
