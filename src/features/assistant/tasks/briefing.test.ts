import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { collectBriefingEvidence } from '@/api/briefing'
import { streamChat } from '@/features/assistant/provider'
import { runBriefing } from '@/features/assistant/tasks/briefing'
import { loadEgressLog } from '@/lib/aiEgress'
import type { AiTaskRequest } from '@/types/aiTask'
import { type BriefingSnapshot, validateBrief } from '@/types/briefing'

vi.mock('@/api/briefing', () => ({ collectBriefingEvidence: vi.fn() }))
vi.mock('@/features/assistant/provider', () => ({
  streamChat: vi.fn(),
  estimateChatRequestBytes: vi.fn(() => 100),
}))
const request: AiTaskRequest = {
  taskId: 'brief-1',
  kind: 'briefing',
  instanceId: 'i1',
  connectionId: 'http://corec.local',
  target: { kind: 'alert', name: 'all' },
  createdAt: '2026-11-29T10:00:00Z',
  window: { since: '2026-11-29T09:00:00Z', until: '2026-11-29T10:00:00Z' },
}
const at = '2026-11-29T09:30:00Z'
const provider = { name: 'local', baseUrl: 'http://127.0.0.1/v1', model: 'test' }
const snapshot: BriefingSnapshot = {
  captured_at: '2026-11-29T10:00:00Z',
  window: request.window!,
  complete: false,
  truncated: false,
  coverage: [
    {
      source: 'alerts',
      available: true,
      received: 1,
      in_window: 1,
      included: 1,
      limit: 100,
      capped: false,
      invalid_timestamps: 0,
      history_bounded: true,
    },
  ],
  evidence: [
    {
      id: 'alerts:1',
      source: 'alerts',
      kind: 'alert_acked',
      at,
      subject: 'plc/temp',
      values: { rule: 'r' },
    },
    {
      id: 'write_history:1',
      source: 'write_history',
      kind: 'write',
      at: '2026-11-29T09:00:00Z',
      subject: 'plc/temp',
      values: { success: false, error: 'timeout' },
    },
  ],
}
const brief = {
  summary: 'Retained records show an acknowledged alert and an earlier failed write.',
  affected_objects: [
    { name: 'plc/temp', statement: 'An alert was recorded.', evidence_ids: ['alerts:1'] },
  ],
  timeline: [
    { at, statement: 'Alert acknowledged.', evidence_ids: ['alerts:1'] },
    { at: '2026-11-29T09:00:00Z', statement: 'Write failed.', evidence_ids: ['write_history:1'] },
  ],
  common_errors: [{ statement: 'A timeout was recorded.', evidence_ids: ['write_history:1'] }],
  known_actions: [{ statement: 'An acknowledgement was recorded.', evidence_ids: ['alerts:1'] }],
  follow_up_checks: [{ what: 'Check the device log.', why_needed: 'The history is bounded.' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  setActiveConnection({ instanceId: 'i1', baseUrl: 'http://corec.local', secret: '' })
  vi.mocked(collectBriefingEvidence).mockResolvedValue(snapshot)
  vi.mocked(streamChat).mockResolvedValue({ content: JSON.stringify(brief), toolCalls: [] })
})

const run = () => runBriefing(request, provider, { signal: new AbortController().signal })

describe('runBriefing', () => {
  it('calls the model once without tools, keeps coverage, and orders the validated sequence', async () => {
    const result = await run()
    expect(streamChat).toHaveBeenCalledTimes(1)
    expect(vi.mocked(streamChat).mock.calls[0][2]).toEqual([])
    expect(vi.mocked(streamChat).mock.calls[0][5]?.categories).toEqual([
      'target_window',
      'alerts',
      'write_history',
      'coverage',
    ])
    expect(result.brief.timeline.map((item) => item.at)).toEqual(['2026-11-29T09:00:00Z', at])
    expect(result.snapshot).toBe(snapshot)
    expect(vi.mocked(streamChat).mock.calls[0][1][1].content).toContain('"complete":false')
    expect(loadEgressLog()[0]).toMatchObject({
      kind: 'briefing',
      host: '127.0.0.1',
      status: 'sent',
      evidenceIds: ['alerts:1', 'write_history:1'],
    })
    expect(JSON.stringify(loadEgressLog())).not.toContain(brief.summary)
  })

  it('accepts a fenced JSON result and rejects unusable output without retrying indefinitely', async () => {
    vi.mocked(streamChat).mockResolvedValueOnce({
      content: `\`\`\`json\n${JSON.stringify(brief)}\n\`\`\``,
      toolCalls: [],
    })
    await expect(run()).resolves.toMatchObject({ brief: { summary: brief.summary } })
    vi.mocked(streamChat).mockResolvedValueOnce({ content: 'not JSON', toolCalls: [] })
    await expect(run()).rejects.toThrow()
    expect(streamChat).toHaveBeenCalledTimes(2)
  })

  it('does not ask a model to reconstruct an incident when all evidence sources failed', async () => {
    vi.mocked(collectBriefingEvidence).mockResolvedValue({
      ...snapshot,
      evidence: [],
      coverage: snapshot.coverage.map((source) => ({ ...source, available: false })),
    })
    await expect(run()).rejects.toThrow(/No recap sources/)
    expect(streamChat).not.toHaveBeenCalled()
  })

  it('does not send evidence after cancellation or a changed connection', async () => {
    const controller = new AbortController()
    vi.mocked(collectBriefingEvidence).mockImplementationOnce(async () => {
      controller.abort()
      return snapshot
    })
    await expect(runBriefing(request, provider, { signal: controller.signal })).rejects.toThrow()
    setActiveConnection({ instanceId: 'i2', baseUrl: 'http://other.local', secret: '' })
    await expect(run()).rejects.toThrow(/connection changed/)
    expect(streamChat).not.toHaveBeenCalled()
  })

  it('records failed egress without retaining operational content', async () => {
    vi.mocked(streamChat).mockRejectedValueOnce(new Error('model offline'))
    await expect(run()).rejects.toThrow(/model offline/)
    expect(loadEgressLog()[0].status).toBe('failed')
    expect(JSON.stringify(loadEgressLog())).not.toContain('timeout')
  })
})

describe('brief validation', () => {
  it('refuses unknown evidence references in every factual section', () => {
    for (const section of [
      'affected_objects',
      'timeline',
      'common_errors',
      'known_actions',
    ] as const) {
      expect(() =>
        validateBrief(
          {
            ...brief,
            [section]: brief[section].map((item) => ({ ...item, evidence_ids: ['invented'] })),
          },
          snapshot.evidence,
        ),
      ).toThrow(/unknown evidence/)
    }
  })

  it('requires a supported timestamp and an actual recorded action', () => {
    expect(() =>
      validateBrief(
        {
          ...brief,
          timeline: [
            { at: '2026-11-29T09:45:00Z', statement: 'Invented order', evidence_ids: ['alerts:1'] },
          ],
        },
        snapshot.evidence,
      ),
    ).toThrow(/timestamp/)
    expect(() =>
      validateBrief(
        {
          ...brief,
          known_actions: [{ statement: 'Write replayed', evidence_ids: ['write_history:1'] }],
        },
        snapshot.evidence,
      ),
    ).toThrow(/no recorded action/)
  })

  it('bounds model-generated lists, text, and citations and rejects empty citations', () => {
    expect(() =>
      validateBrief({ ...brief, summary: 'x'.repeat(1601) }, snapshot.evidence),
    ).toThrow()
    expect(() =>
      validateBrief(
        { ...brief, common_errors: Array(13).fill(brief.common_errors[0]) },
        snapshot.evidence,
      ),
    ).toThrow()
    expect(() =>
      validateBrief(
        { ...brief, affected_objects: [{ ...brief.affected_objects[0], evidence_ids: [] }] },
        snapshot.evidence,
      ),
    ).toThrow()
    expect(() => validateBrief({ ...brief, extra_action: 'ack' }, snapshot.evidence)).toThrow()
  })
})
