import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { collectBriefingEvidence } from '@/api/briefing'
import { ApiError, apiRequest } from '@/api/client'
import { briefingRecords, localBriefingEvidence } from '@/lib/briefingRecords'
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
        device_alias: 'device#1',
        has_error: true,
      },
      { driver: 'plc', tag: 'temp', source: 'api', success: true },
      { driver: 'plc', tag: 'temp', source: 'command', success: false, has_error: true },
    ])
    expect(JSON.stringify(snapshot)).not.toContain('private-')
    const local = localBriefingEvidence(snapshot).filter((row) => row.kind === 'write')
    expect(local.map((row) => row.subject)).toEqual([
      'plc/private-device/temp',
      'plc/temp',
      'plc/temp',
    ])
    expect(local[0].values).toMatchObject({ device: 'private-device', error: 'timeout' })
    expect(local[1].object_id).toBe(local[2].object_id)
    expect(JSON.stringify(local)).not.toMatch(/private-(write-value|client-address)/)
  })

  it('keeps the full local tuple and an unambiguous alias across sources without sending caller details', async () => {
    const prefix = '东'.repeat(250)
    const writes = [
      { ...write, driver: 'A/B', device: `${prefix}1`, tag: 'out' },
      { ...write, driver: 'A', device: `B/${prefix}1`, tag: 'out' },
      { ...write, driver: 'A/B', device: `${prefix}2`, tag: 'out' },
      { ...write, driver: 'A/B', device: `${prefix}1`, tag: 'other' },
    ]
    const failed_writes = writes.slice(0, 2).map((command) => ({
      ...deadLetter,
      command,
      error: `private-user on ${command.device}`,
      transport: 'private-transport',
    }))
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path.startsWith('/write/history')) return { writes, count: writes.length }
      if (path.startsWith('/write/failed')) return { failed_writes }
      return responses(path)
    })
    const snapshot = await collect()
    const local = localBriefingEvidence(snapshot)
    const points = local.filter((row) => row.kind === 'write')
    expect(points.map((row) => row.subject)).toEqual([
      `"A/B"/${prefix}1/out`,
      `A/"B/${prefix}1"/out`,
      `"A/B"/${prefix}2/out`,
      `"A/B"/${prefix}1/other`,
    ])
    expect(new Set(points.map((row) => row.object_id)).size).toBe(4)
    expect(new Set(points.map((row) => row.values.device_alias)).size).toBe(3)
    expect(points[0].values.device_alias).toBe(points[3].values.device_alias)
    for (const queue of ['engine', 'ingress']) {
      const rows = local.filter((row) => row.values.queue === queue)
      expect(rows.map((row) => row.subject)).toEqual(points.slice(0, 2).map((row) => row.subject))
      expect(rows[0].values).toMatchObject({
        device: writes[0].device,
        device_alias: points[0].values.device_alias,
        transport: 'private-transport',
        attempts: 3,
      })
      expect(rows[0].object_id).not.toBe(points[0].object_id)
      expect(rows[0].object_id).not.toBe(rows[1].object_id)
    }
    expect(JSON.stringify(snapshot.evidence)).not.toMatch(/private-|东/)
    expect(JSON.stringify(local)).not.toMatch(/private-(write-value|client-address)/)
  })

  it('omits oversized targets rather than merging or partially displaying their names', async () => {
    const writes = [{ ...write, device: '东'.repeat(BRIEFING_EVIDENCE_BYTES) }, write]
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path.startsWith('/write/history') ? { writes, count: 2 } : responses(path),
    )
    const snapshot = await collect()
    expect(snapshot.coverage[1]).toMatchObject({ objects_omitted: 1, included: 1, capped: true })
    expect(snapshot.localReceipts.has('write_history:1')).toBe(false)
    expect(snapshot.localReceipts.get('write_history:2')?.subject).toBe('plc/temp')
    expect(snapshot.partial).toBe(true)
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
    expect(snapshot.partial).toBe(true)
    expect(snapshot.truncated).toBe(false)
    expect(JSON.stringify(snapshot)).not.toContain('private-error-body')
  })

  it('retains all 60 active keys ahead of duplicate lifecycle events and a newer write flood', async () => {
    const alerts = Array.from({ length: 60 }, (_, i) => ({
      ...alert,
      key: `r${i}|plc|temp`,
      rule: `r${i}`,
    }))
    const history = alerts.map((item) => ({ alert: item, type: 'fired', at }))
    const writes = Array.from({ length: 100 }, (_, i) => ({
      ...write,
      tag: `t${i}`,
      timestamp: request.window!.until,
    }))
    vi.mocked(apiRequest).mockImplementation(async (path) => {
      if (path === '/alerts') return { alerts, history, active_count: 60, acked_count: 60 }
      if (path.startsWith('/write/history')) return { writes, count: 100, has_more: false }
      return responses(path)
    })
    const { coverage, evidence, partial } = await collect()
    expect(coverage[0]).toMatchObject({
      received: 120,
      active: 60,
      in_window: 60,
      objects_seen: 60,
      objects_included: 60,
      objects_omitted: 0,
      capped: true,
      omitted: { alert_fired: expect.any(Number) },
    })
    expect(coverage[0].omitted.alert_fired).toBeGreaterThanOrEqual(20)
    expect(coverage[0].omitted.alert_active).toBeUndefined()
    expect(coverage.slice(1).every((item) => item.objects_included > 0)).toBe(true)
    expect(partial).toBe(true)
    const { active } = briefingRecords(evidence)
    expect(active.map((row) => row.values.key)).toEqual(alerts.map((item) => item.key))
    expect(new Set(active.map((row) => row.object_id)).size).toBe(60)
    expect(evidence.length).toBeLessThanOrEqual(BRIEFING_EVIDENCE_LIMIT)
    expect(new TextEncoder().encode(JSON.stringify(evidence)).length).toBeLessThanOrEqual(
      BRIEFING_EVIDENCE_BYTES,
    )
  })

  it('counts genuinely omitted objects separately from skipped events under a source cap', async () => {
    const alerts = Array.from({ length: 105 }, (_, i) => ({ ...alert, key: `k${i}` }))
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/alerts'
        ? { alerts, history: [], active_count: 105, acked_count: 105 }
        : responses(path),
    )
    expect((await collect()).coverage[0]).toMatchObject({
      objects_seen: 105,
      objects_included: 100,
      objects_omitted: 5,
      omitted: { alert_active: 5 },
    })
  })

  it('does not let duplicate registry rows displace a distinct object or mask the gap', async () => {
    const alerts = [...Array(100).fill(alert), { ...alert, key: 'other|plc|temp', rule: 'other' }]
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/alerts'
        ? { alerts, history: [], active_count: 101, acked_count: 101 }
        : responses(path),
    )
    const snapshot = await collect()
    expect(snapshot.partial).toBe(true)
    expect(snapshot.coverage[0]).toMatchObject({
      registry_partial: true,
      included: 2,
      objects_seen: 2,
      objects_included: 2,
      objects_omitted: 0,
      omitted: { alert_active: 99 },
    })
    expect(briefingRecords(snapshot.evidence).active.map((row) => row.values.rule)).toEqual([
      'r',
      'other',
    ])
  })

  it('separates ongoing pre-window state from events and never treats registry flags as actions', async () => {
    const first_fired = '2026-11-29T06:00:00Z'
    const last_fired = '2026-11-29T08:00:00Z'
    const future = '2026-11-29T10:00:00.000000001Z'
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path === '/alerts'
        ? {
            alerts: [
              { ...alert, first_fired, last_fired, count: 450 },
              { ...alert, key: 'future', first_fired: future, last_fired: future },
            ],
            history: [
              { alert, at: last_fired, type: 'acked' },
              { alert, at: future, type: 'fired' },
            ],
            active_count: 2,
            acked_count: 2,
          }
        : responses(path),
    )
    const snapshot = await collect()
    expect(snapshot.coverage[0]).toMatchObject({ active: 1, in_window: 0, included: 1 })
    expect(snapshot.coverage[0].first_at).toBeUndefined()
    const { active, actions } = briefingRecords(snapshot.evidence)
    expect(active).toMatchObject([
      {
        at: last_fired,
        values: {
          started_before_window: true,
          first_fired,
          last_fired,
          lifecycle_count: 450,
          acked_at_capture: true,
        },
      },
    ])
    expect(active[0].values).not.toHaveProperty('count')
    expect(actions.map((item) => item.kind)).toEqual(['config_change'])
  })

  it.each([
    { has_more: false, total: 100, capped: false },
    { has_more: true, total: 109, capped: true },
    { has_more: true, total: undefined, capped: true },
    { has_more: undefined, total: 100, capped: false },
    { has_more: undefined, total: undefined, capped: false },
  ])(
    'distinguishes a full page from confirmed or unknown pagination: %o',
    async ({ has_more, total, capped }) => {
      vi.mocked(apiRequest).mockImplementation(async (path) =>
        path.startsWith('/write/history')
          ? { writes: Array(100).fill(write), count: 100, has_more, total }
          : responses(path),
      )
      const { coverage, partial, truncated } = await collect()
      const unknown = has_more === undefined && total === undefined
      expect(coverage[1]).toMatchObject({
        included: 100,
        capped,
        objects_included: 1,
        objects_omitted: 0,
      })
      expect(coverage[1].has_more).toBe(has_more)
      expect(coverage[1].total).toBe(total)
      expect(Boolean(coverage[1].page_unknown)).toBe(unknown)
      expect(partial).toBe(capped || unknown)
      expect(truncated).toBe(capped)
    },
  )

  it('distinguishes same-named points without leaking devices and preserves unresolved attempts', async () => {
    const first = '2026-11-29T09:00:00.000000001Z'
    const last = '2026-11-29T09:00:00.000000002Z'
    const writes = [
      { ...write, timestamp: last, device: 'private-A', success: true, error: undefined },
      { ...write, timestamp: first, device: 'private-A', outcome_unknown: true },
      { ...write, timestamp: first, device: 'private-B' },
    ]
    vi.mocked(apiRequest).mockImplementation(async (path) =>
      path.startsWith('/write/history') ? { writes, count: 3, has_more: true } : responses(path),
    )
    const snapshot = await collect()
    const { coverage, evidence } = snapshot
    expect(coverage[1]).toMatchObject({
      objects_seen: 2,
      first_at: first,
      last_at: last,
      capped: true,
    })
    const { unknown, actions, objects } = briefingRecords(
      localBriefingEvidence(snapshot).filter((row) => row.kind === 'write'),
    )
    expect(unknown[0].subject).toBe('plc/private-A/temp')
    expect(objects[1].first.subject).toBe('plc/private-B/temp')
    expect(unknown.map((item) => item.at)).toEqual([first])
    expect(actions.map((item) => item.at)).toEqual([last])
    expect(objects).toHaveLength(2)
    expect(objects[0]).toMatchObject({ first: unknown[0], last: actions[0] })
    expect(JSON.stringify(evidence)).not.toContain('private-')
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
