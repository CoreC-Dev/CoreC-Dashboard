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
      confidence: 'medium',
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
  const { runDiagnosis } = await import('@/features/assistant/tasks/diagnosis')
  return runDiagnosis
}

describe('runDiagnosis', () => {
  it('drops facts that cite no evidence in the snapshot', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify(validDiagnosis),
      toolCalls: [],
    })
    const runDiagnosis = await load()

    const result = await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    expect(result.diagnosis.facts).toHaveLength(2)
    expect(result.unsupportedFacts).toBe(1)
    expect(result.snapshot.evidence).toHaveLength(2)
  })

  it('repairs one malformed answer and keeps the corrected one', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat)
      .mockResolvedValueOnce({ content: 'not json at all', toolCalls: [] })
      .mockResolvedValueOnce({ content: JSON.stringify(validDiagnosis), toolCalls: [] })
    const runDiagnosis = await load()

    const result = await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    expect(streamChat).toHaveBeenCalledTimes(2)
    expect(result.diagnosis.summary).toContain('plc2')
  })

  it('fails when the repair is also unusable', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({ content: '{"summary": 42}', toolCalls: [] })
    const runDiagnosis = await load()

    await expect(
      runDiagnosis(request(), provider, { signal: new AbortController().signal }),
    ).rejects.toThrow(/unusable diagnosis/)
  })

  it('records where the request went, never its content', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify(validDiagnosis),
      toolCalls: [],
    })
    const runDiagnosis = await load()

    await runDiagnosis(request(), provider, { signal: new AbortController().signal })

    const log = loadEgressLog()
    expect(log).toHaveLength(1)
    expect(log[0].host).toBe('127.0.0.1')
    expect(log[0].status).toBe('sent')
    expect(JSON.stringify(log[0])).not.toContain('network interruption')
  })
})
