import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { collectBriefingEvidence } from '@/api/briefing'
import { apiRequest } from '@/api/client'
import { streamChat } from '@/features/assistant/provider'
import { runBriefing } from '@/features/assistant/tasks/briefing'
import { loadEgressLog } from '@/lib/aiEgress'
import { briefingRecords } from '@/lib/briefingRecords'
import { validateReview } from '@/lib/evidenceReview'
import type { AiTaskRequest } from '@/types/aiTask'

vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  apiRequest: vi.fn(),
}))
vi.mock('@/features/assistant/provider', () => ({ streamChat: vi.fn() }))
const request: AiTaskRequest = {
  taskId: 'brief-1',
  kind: 'briefing',
  instanceId: 'i1',
  connectionId: 'http://corec.local',
  target: { kind: 'alert', name: 'all' },
  createdAt: '2026-11-29T10:00:00Z',
  window: { since: '2026-11-29T09:00:00Z', until: '2026-11-29T10:00:00Z' },
}
const connection = {
  instanceId: request.instanceId,
  baseUrl: request.connectionId,
  secret: 'private',
}
const at = '2026-11-29T09:30:00Z'
const provider = { name: 'local', baseUrl: 'http://127.0.0.1/v1', model: 'test' }
const alert = {
  key: 'r|plc-A|temp',
  rule: 'r',
  driver: 'plc-A',
  tag: 'temp',
  quality: 0,
  first_fired: at,
  last_fired: at,
  count: 1,
  acked: true,
}
const brief = { focus: [{ id: 'alerts:1', check: 'alert' }] }
const beforeSend = vi.fn(async () => 'once' as const)
const options = { signal: new AbortController().signal, beforeSend }
const run = () => runBriefing(request, provider, options)

function empty(path: string) {
  if (path === '/alerts') return { alerts: [], history: [], active_count: 0, acked_count: 0 }
  if (path.startsWith('/write/history')) return { writes: [], count: 0, has_more: false }
  if (path.startsWith('/write/failed')) return { failed_writes: [], count: 0 }
  if (path === '/configs/audit') return { changes: [], count: 0 }
  throw new Error(`unexpected path ${path}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  setActiveConnection(connection)
  vi.mocked(apiRequest).mockImplementation(async (path) =>
    path === '/alerts' ? { ...empty(path), history: [{ type: 'acked', alert, at }] } : empty(path),
  )
  vi.mocked(streamChat).mockResolvedValue({ content: JSON.stringify(brief), toolCalls: [] })
})

afterEach(() => setActiveConnection(null))

describe('runBriefing', () => {
  it('collects without consent, then explains the exact snapshot without a second read or audit', async () => {
    const result = await runBriefing({ ...request, evidenceOnly: true }, provider, options)
    expect(result).toMatchObject({ brief: null, skipped: 'evidence_only' })
    expect(streamChat).not.toHaveBeenCalled()
    expect(beforeSend).not.toHaveBeenCalled()
    expect(briefingRecords(result.snapshot.evidence).actions).toMatchObject([
      { kind: 'alert_acked', subject: 'plc-A/temp' },
    ])
    const explained = await runBriefing(request, provider, {
      ...options,
      snapshot: result.snapshot,
    })
    expect(apiRequest).toHaveBeenCalledTimes(5)
    expect(explained.snapshot).toBe(result.snapshot)
    expect(explained.brief).toEqual(brief)
    expect(streamChat).toHaveBeenCalledTimes(1)
    const [, messages, tools, , signal, send] = vi.mocked(streamChat).mock.calls[0]
    expect(tools).toEqual([])
    expect(signal).toBe(options.signal)
    expect(send).toEqual({
      taskId: request.taskId,
      kind: request.kind,
      beforeSend,
      categories: [
        'target_window',
        'alerts',
        'write_history',
        'dead_letters_engine',
        'dead_letters_ingress',
        'config_audit',
        'coverage',
      ],
    })
    expect(JSON.parse(messages[1].content)).toMatchObject({
      complete: false,
      evidence: result.snapshot.evidence,
      coverage: result.snapshot.coverage,
    })
    expect(messages[1].content).not.toMatch(/generation|private|corec\.local/)
    expect(loadEgressLog()).toEqual([])
  })

  it.each([undefined, null, { ...provider, model: '' }])(
    'retains records with no configured provider (%j)',
    async (missing) => {
      const result = await runBriefing(request, missing, options)
      expect(result).toMatchObject({ brief: null, skipped: 'no_provider' })
      expect(result.snapshot.evidence).toHaveLength(1)
      expect(streamChat).not.toHaveBeenCalled()
      expect(beforeSend).not.toHaveBeenCalled()
    },
  )

  it.each([false, true])(
    'never requests interpretation without observations (unavailable=%s)',
    async (unavailable) => {
      vi.mocked(apiRequest).mockImplementation(async (path) => {
        if (unavailable) throw new Error('private backend error')
        return empty(path)
      })
      const result = await run()
      expect(result).toMatchObject({
        brief: null,
        skipped: 'no_observations',
        snapshot: { partial: unavailable, evidence: [] },
      })
      expect(result.snapshot.coverage).toHaveLength(5)
      expect(result.snapshot.coverage.every((item) => item.available === !unavailable)).toBe(true)
      expect(streamChat).not.toHaveBeenCalled()
      expect(beforeSend).not.toHaveBeenCalled()
    },
  )

  it('accepts fenced JSON, keeps the original snapshot on transport or validation failure, and never retries', async () => {
    vi.mocked(streamChat).mockResolvedValueOnce({
      content: `\`\`\`json\n${JSON.stringify(brief)}\n\`\`\``,
      toolCalls: [],
    })
    await expect(run()).resolves.toMatchObject({ brief })
    const snapshot = await collectBriefingEvidence(request, options)
    vi.mocked(streamChat).mockRejectedValueOnce(new Error('private model error'))
    const failed = await runBriefing(request, provider, { ...options, snapshot })
    expect(failed).toEqual({ snapshot, brief: null, failure: 'model_request_failed' })
    expect(failed.snapshot).toBe(snapshot)
    expect(loadEgressLog()).toEqual([])
    for (const content of [
      'not JSON',
      'x'.repeat(48_001),
      JSON.stringify({ ...brief, summary: '' }),
    ]) {
      vi.mocked(streamChat).mockResolvedValueOnce({ content, toolCalls: [] })
      await expect(runBriefing(request, provider, { ...options, snapshot })).resolves.toEqual({
        snapshot,
        brief: null,
        failure: 'invalid_model_output',
      })
    }
    expect(streamChat).toHaveBeenCalledTimes(5)
  })

  it('rejects an invented action even when its citation really is an acknowledgement', async () => {
    const invented = { statement: 'B was replayed and recovered.', evidence_ids: ['alerts:1'] }
    vi.mocked(streamChat).mockResolvedValueOnce({
      content: JSON.stringify({ ...brief, known_actions: [invented] }),
      toolCalls: [],
    })
    const result = await run()
    expect(result).toMatchObject({ brief: null, failure: 'invalid_model_output' })
    expect(JSON.stringify(result)).not.toContain(invented.statement)
    expect(briefingRecords(result.snapshot.evidence).actions).toMatchObject([
      { kind: 'alert_acked', at, subject: 'plc-A/temp', values: { key: alert.key } },
    ])
  })

  it('rejects reuse across targets, windows, site changes and even identical reconnects', async () => {
    const snapshot = await collectBriefingEvidence(request, options)
    for (const changed of [
      { ...request, target: { kind: 'alert' as const, name: 'other' } },
      { ...request, window: { ...request.window!, since: at } },
      { ...request, instanceId: 'other' },
      { ...request, connectionId: 'http://other.local' },
    ]) {
      await expect(runBriefing(changed, provider, { ...options, snapshot })).rejects.toThrow()
    }
    setActiveConnection(connection)
    await expect(runBriefing(request, provider, { ...options, snapshot })).rejects.toThrow(
      /connection changed/,
    )
    expect(apiRequest).toHaveBeenCalledTimes(5)
    expect(streamChat).not.toHaveBeenCalled()
  })

  it('propagates cancellation and rejects late model responses after switching sites', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      runBriefing(request, provider, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(apiRequest).not.toHaveBeenCalled()
    vi.mocked(streamChat).mockRejectedValueOnce(new DOMException('declined', 'AbortError'))
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    vi.mocked(streamChat).mockImplementationOnce(async () => {
      setActiveConnection(null)
      return { content: JSON.stringify(brief), toolCalls: [] }
    })
    await expect(run()).rejects.toThrow(/connection changed/)
  })
})

describe('interpretation validation', () => {
  it('checks all citation lists and forbids model-authored record fields, tools and oversized text', async () => {
    const { evidence } = await collectBriefingEvidence(request, options)
    for (const fields of [
      { focus: [{ id: 'invented', check: 'alert' }] },
      { focus: [{ id: 'alerts:1', check: 'delivery' }] },
      { focus: [{ id: 'alerts:1', check: 'alert', statement: 'Issue resolved' }] },
      { summary: 'Repeat the last write' },
      { timeline: [] },
      { affected_objects: [] },
      { extra_action: 'ack' },
      { focus: Array(7).fill(brief.focus[0]) },
      { counterevidence: [{ statement: 'no support', evidence_ids: [] }] },
    ])
      expect(() => validateReview({ ...brief, ...fields }, evidence)).toThrow()
    vi.mocked(streamChat).mockResolvedValueOnce({
      content: JSON.stringify(brief),
      toolCalls: [{ id: 'x', name: 'ack', arguments: '{}' }],
    })
    await expect(run()).resolves.toMatchObject({ brief: null, failure: 'invalid_model_output' })
  })
})
