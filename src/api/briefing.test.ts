import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { collectBriefingEvidence } from '@/api/briefing'
import { ApiError, apiRequest } from '@/api/client'
import type { AiTaskRequest } from '@/types/aiTask'
import {
  BRIEFING_EVIDENCE_BYTES,
  BRIEFING_EVIDENCE_LIMIT,
  BRIEFING_SOURCE_LIMIT,
} from '@/types/briefing'

vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  apiRequest: vi.fn(),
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
const alert = {
  key: 'r|plc|temp',
  rule: 'r',
  driver: 'plc',
  tag: 'temp',
  value: 'private-point-value',
  quality: 0,
  first_fired: at,
  last_fired: at,
  count: 1,
  acked: true,
}
const write = {
  timestamp: at,
  driver: 'plc',
  tag: 'temp',
  value: 'private-write-value',
  type: 'string',
  success: false,
  source: 'api',
  remote: 'private-client-address',
  error: 'timeout',
}
const deadLetter = {
  command: { driver: 'plc', tag: 'temp', value: 'private-command-value' },
  failed_at: at,
  attempts: 3,
  error: 'timeout',
  transport: 'mqtt',
}

function responses(path: string): unknown {
  if (path === '/alerts')
    return {
      alerts: [alert],
      history: [{ at, type: 'acked', alert }],
      active_count: 1,
      acked_count: 1,
    }
  if (path.startsWith('/write/history')) return { writes: [write], count: 1 }
  if (path.startsWith('/write/failed')) return { failed_writes: [deadLetter], count: 1 }
  if (path === '/configs/audit')
    return {
      changes: [
        {
          at,
          action: 'patch',
          keys: ['log-level'],
          details: 'private-details',
          remote: 'private-client-address',
        },
      ],
      count: 1,
    }
  throw new Error(`unexpected path ${path}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  setActiveConnection({
    instanceId: 'i1',
    baseUrl: 'http://corec.local',
    secret: 'private-credential',
  })
  vi.mocked(apiRequest).mockImplementation(async (path) => responses(path))
})
afterEach(() => {
  setActiveConnection(null)
  vi.useRealTimers()
})

const collect = () => collectBriefingEvidence(request, { signal: new AbortController().signal })

describe('bounded REST recap evidence', () => {
  it('makes five read-only requests, limits writes on the server, and omits raw values/commands/client details', async () => {
    const snapshot = await collect()
    expect(apiRequest).toHaveBeenCalledTimes(5)
    const writeCall = vi
      .mocked(apiRequest)
      .mock.calls.find(([path]) => path.startsWith('/write/history'))!
    const query = new URL(writeCall[0], 'http://test').searchParams
    expect(query.get('since')).toBe(request.window!.since)
    expect(query.get('limit')).toBe(String(BRIEFING_SOURCE_LIMIT))
    for (const [, options] of vi.mocked(apiRequest).mock.calls) {
      expect(options?.method).toBeUndefined()
      expect(options?.body).toBeUndefined()
      expect(options?.signal).toBeInstanceOf(AbortSignal)
    }
    expect(snapshot.evidence).toHaveLength(6)
    expect(snapshot.complete).toBe(false)
    expect(snapshot.coverage.every((item) => item.history_bounded)).toBe(true)
    expect(JSON.stringify(snapshot)).not.toMatch(/private-/)
  })

  it('keeps every write origin and outcome without sending values or client details', async () => {
    const writes = [
      { ...write, source: 'api-batch', device: 'private-device', raw: true, outcome_unknown: true },
      { ...write, source: 'api', success: true, error: undefined },
      { ...write, source: 'command', remote: undefined },
    ]
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path.startsWith('/write/history') ? { writes, count: writes.length } : responses(path),
    )
    const snapshot = await collect()
    expect(snapshot.coverage.find((item) => item.source === 'write_history')).toMatchObject({
      available: true,
      received: 3,
      in_window: 3,
      included: 3,
    })
    const evidence = snapshot.evidence.filter((item) => item.source === 'write_history')
    expect(evidence.map((item) => item.values)).toEqual([
      {
        driver: 'plc',
        tag: 'temp',
        source: 'api-batch',
        success: false,
        outcome_unknown: true,
        error: 'timeout',
      },
      { driver: 'plc', tag: 'temp', source: 'api', success: true },
      { driver: 'plc', tag: 'temp', source: 'command', success: false, error: 'timeout' },
    ])
    expect(JSON.stringify(snapshot)).not.toContain('private-')
  })

  it('reports an unknown write origin as an evidence gap, not a partial history', async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path.startsWith('/write/history')
        ? { writes: [write, { ...write, source: 'unknown' }], count: 2 }
        : responses(path),
    )
    const snapshot = await collect()
    expect(snapshot.coverage.find((item) => item.source === 'write_history')).toMatchObject({
      available: false,
      included: 0,
    })
    expect(snapshot.evidence.some((item) => item.source === 'write_history')).toBe(false)
  })

  it('filters both ends of the fixed window and excludes malformed timestamps', async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path.startsWith('/write/history')
        ? {
            writes: [
              { ...write, timestamp: '2026-11-29T08:59:59Z' },
              { ...write, timestamp: '2026-11-29T10:00:01Z' },
              { ...write, timestamp: 'not-a-time' },
              { ...write, timestamp: request.window!.since },
              { ...write, timestamp: request.window!.until },
            ],
            count: 5,
          }
        : responses(path),
    )
    const snapshot = await collect()
    expect(
      snapshot.evidence.filter((item) => item.source === 'write_history').map((item) => item.at),
    ).toEqual([request.window!.until, request.window!.since])
    expect(snapshot.coverage.find((item) => item.source === 'write_history')).toMatchObject({
      included: 2,
      invalid_timestamps: 1,
    })
    expect(snapshot.truncated).toBe(true)
  })

  it('bounds each source, the total count, and UTF-8 prompt evidence bytes', async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === '/alerts')
        return {
          alerts: [],
          history: Array.from({ length: 250 }, () => ({
            at,
            type: 'fired',
            alert: { ...alert, driver: '界'.repeat(240), tag: '点'.repeat(240) },
          })),
          active_count: 0,
          acked_count: 0,
        }
      if (path.startsWith('/write/history'))
        return {
          writes: Array.from({ length: 100 }, () => ({ ...write, error: '错'.repeat(240) })),
          count: 100,
        }
      if (path.startsWith('/write/failed'))
        return {
          failed_writes: Array.from({ length: 120 }, () => ({
            ...deadLetter,
            error: '错'.repeat(240),
          })),
          count: 120,
        }
      return { changes: Array.from({ length: 120 }, () => ({ at, action: 'reload' })), count: 120 }
    })
    const snapshot = await collect()
    expect(snapshot.evidence.length).toBeLessThanOrEqual(BRIEFING_EVIDENCE_LIMIT)
    expect(
      new TextEncoder().encode(JSON.stringify(snapshot.evidence)).byteLength,
    ).toBeLessThanOrEqual(BRIEFING_EVIDENCE_BYTES)
    expect(snapshot.coverage.every((item) => item.included <= BRIEFING_SOURCE_LIMIT)).toBe(true)
    expect(snapshot.coverage.find((item) => item.source === 'write_history')?.capped).toBe(true)
    expect(snapshot.truncated).toBe(true)
  })

  it('records unsupported and malformed sources as gaps, not empty histories', async () => {
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === '/alerts') throw new ApiError(501, 'not supported', 'private-error-body')
      if (path === '/configs/audit') return { changes: 'not an array' }
      return responses(path)
    })
    const snapshot = await collect()
    expect(snapshot.coverage.find((item) => item.source === 'alerts')).toMatchObject({
      available: false,
      reason: 'HTTP 501',
    })
    expect(snapshot.coverage.find((item) => item.source === 'config_audit')?.available).toBe(false)
    expect(snapshot.coverage.find((item) => item.source === 'write_history')?.available).toBe(true)
    expect(JSON.stringify(snapshot)).not.toContain('private-error-body')
  })

  it('refuses invalid, reversed, or overlong windows before issuing any requests', async () => {
    for (const window of [
      { since: 'invalid', until: at },
      { since: at, until: at },
      { since: '2026-11-27T09:00:00Z', until: at },
    ]) {
      await expect(
        collectBriefingEvidence({ ...request, window }, { signal: new AbortController().signal }),
      ).rejects.toThrow()
    }
    expect(apiRequest).not.toHaveBeenCalled()
  })

  it('honors cancellation before collection and never retargets after an instance switch', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(collectBriefingEvidence(request, { signal: controller.signal })).rejects.toThrow()
    expect(apiRequest).not.toHaveBeenCalled()
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      setActiveConnection({ instanceId: 'i2', baseUrl: 'http://other.local', secret: '' })
      return responses(path)
    })
    await expect(collect()).rejects.toThrow(/connection changed/)
  })

  it('aborts hung REST calls at the collection deadline and clears its timer', async () => {
    vi.useFakeTimers()
    vi.mocked(apiRequest).mockImplementation(
      (_path, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          )
        }),
    )
    const pending = collect()
    await vi.advanceTimersByTimeAsync(10_000)
    const snapshot = await pending
    expect(snapshot.coverage.every((item) => !item.available && item.reason === 'timeout')).toBe(
      true,
    )
    expect(vi.getTimerCount()).toBe(0)
  })
})
