// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiTaskRequest } from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'

vi.mock('@/api/endpoints', () => ({ getConfigProjection: vi.fn() }))
vi.mock('@/features/assistant/provider', () => ({
  streamChat: vi.fn(),
  estimateChatRequestBytes: vi.fn(() => 100),
}))

const provider: AssistantProvider = {
  name: 'test',
  baseUrl: 'http://127.0.0.1:1/v1',
  model: 'm',
}

const projection = {
  schema_version: '1',
  captured_at: 't',
  config_digest: 'sha256:abc',
  scope: 'drivers',
  redacted: ['drivers[plc1].settings.password'],
  drivers: [{ name: 'plc1', type: 'modbus', tags: [{ name: 'temp', address: '1' }] }],
}
const allProjection = {
  ...projection,
  scope: 'all',
  global: { api: { secret_set: true }, node: { id: 'unrelated-global-node' } },
  drivers: [
    ...projection.drivers,
    { name: 'other-driver', type: 'mqtt', settings: { password: 'unrelated-global-secret' } },
  ],
  rules: [{ name: 'hot-temp', match: "tag == 'temp' && value > 90", action: 'alert' }],
}

function request(): AiTaskRequest {
  return {
    taskId: 't1',
    kind: 'config-proposal',
    instanceId: 'i1',
    connectionId: 'c1',
    target: { kind: 'driver', name: 'plc1' },
    createdAt: '2026-11-29T05:00:00Z',
  }
}

const validProposal = {
  config_digest: 'sha256:abc',
  target: { kind: 'driver', name: 'plc1' },
  changes: [
    {
      path: 'drivers.plc1.settings.timeout',
      before: '5s',
      after: '10s',
      reason: 'reads are slower than the timeout allows',
      confidence: 'medium',
    },
  ],
  unknowns: [],
  risks: [],
}

beforeEach(async () => {
  vi.resetModules()
  const endpoints = await import('@/api/endpoints')
  vi.mocked(endpoints.getConfigProjection).mockImplementation(
    async (params) => (params?.scope === 'all' ? allProjection : projection) as never,
  )
})

describe('runConfigProposal', () => {
  it('accepts an assessment with no proposed change', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify({ ...validProposal, changes: [] }),
      toolCalls: [],
    })
    const { runConfigProposal } = await import('@/features/assistant/tasks/configProposal')
    const result = await runConfigProposal(request(), provider, {
      signal: new AbortController().signal,
    })
    expect(result.proposal.changes).toEqual([])
  })

  it('returns the draft with its computed impact', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify(validProposal),
      toolCalls: [],
    })
    const { runConfigProposal } = await import('@/features/assistant/tasks/configProposal')

    const result = await runConfigProposal(request(), provider, {
      signal: new AbortController().signal,
    })

    expect(result.proposal.changes[0].after).toBe('10s')
    expect(result.impacted.some((i) => i.kind === 'driver' && i.name === 'plc1')).toBe(true)
    expect(result.impacted.some((i) => i.kind === 'rule' && i.name === 'hot-temp')).toBe(true)
    expect(result.projection.rules?.[0]?.name).toBe('hot-temp')
    const prompt = vi.mocked(streamChat).mock.calls[0][1][1].content
    expect(prompt).toContain('impact_context')
    expect(prompt).toContain('hot-temp')
    expect(prompt).not.toContain('unrelated-global-secret')
    expect(prompt).not.toContain('unrelated-global-node')
    expect(prompt).not.toContain('other-driver')
  })

  it('refuses a draft bound to a stale digest', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify({ ...validProposal, config_digest: 'sha256:old' }),
      toolCalls: [],
    })
    const { runConfigProposal } = await import('@/features/assistant/tasks/configProposal')

    await expect(
      runConfigProposal(request(), provider, { signal: new AbortController().signal }),
    ).rejects.toThrow(/configuration changed/)
  })

  it('rejects a shape that does not match the proposal schema', async () => {
    const { streamChat } = await import('@/features/assistant/provider')
    vi.mocked(streamChat).mockResolvedValue({
      content: JSON.stringify({ config_digest: 'sha256:abc' }),
      toolCalls: [],
    })
    const { runConfigProposal } = await import('@/features/assistant/tasks/configProposal')

    await expect(
      runConfigProposal(request(), provider, { signal: new AbortController().signal }),
    ).rejects.toThrow()
  })

  it('refuses mixed config digests before asking the model', async () => {
    const { getConfigProjection } = await import('@/api/endpoints')
    vi.mocked(getConfigProjection).mockImplementation(
      async (params) =>
        (params?.scope === 'all'
          ? { ...allProjection, config_digest: 'changed' }
          : projection) as never,
    )
    const { streamChat } = await import('@/features/assistant/provider')
    const { runConfigProposal } = await import('@/features/assistant/tasks/configProposal')
    await expect(
      runConfigProposal(request(), provider, { signal: new AbortController().signal }),
    ).rejects.toThrow(/dependency references/)
    expect(streamChat).not.toHaveBeenCalled()
  })
})
