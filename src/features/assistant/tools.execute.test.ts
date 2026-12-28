// @vitest-environment jsdom
// Execution tests for the assistant's tools: what each verb sends to the
// control plane, and what it hands back to the model.
//
// tools.test.ts checks the REGISTRY (which verbs exist, read vs write). This
// file checks the VERBS themselves by calling execute().
//
// The seam is apiRequest from @/api/client. Below it is the dashboard's own HTTP
// client, which has its own tests; above it is the tool, which is what is under
// test here. apiRequest throws ApiError for non-2xx, so stubbing it with an
// ApiError reproduces exactly what a refused write looks like to a tool.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { useConnectionStore } from '@/stores/connectionStore'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  const { ApiError: RealApiError } = actual
  return {
    ...actual,
    apiRequest: (path: string, opts?: unknown) => apiRequestMock(path, opts),
    apiRequestFor: (_conn: unknown, path: string, opts: RequestInit) => post(path, opts),
    // Keep the real ApiError: error classification (reasonOf) is what these
    // tests are about, and a stubbed error class would test the stub.
    ApiError: RealApiError,
  }
})

const apiRequestMock = vi.fn<(path: string, opts?: unknown) => Promise<unknown>>()
const post = vi.fn<(path: string, opts: RequestInit) => Promise<unknown>>()

function point(tag: string, value = 1, driver = 'plc1', type = 'int16') {
  return { tag, driver, value, type, quality: 0, timestamp: '2026-12-03T10:00:00Z' }
}
function inventory(driver = 'd', tag = 'sp', type = 'bool') {
  apiRequestMock.mockImplementation(async (path) => {
    if (path === '/drivers')
      return {
        drivers: [
          {
            name: driver,
            state: 2,
            can_write: true,
            write_route: 'driver-tag',
            write_revision: 'plcA',
          },
        ],
      }
    if (path === `/tags/snapshot?driver=${driver}`)
      return { scope: { driver }, complete: true, points: [point(tag, 1, driver, type)] }
    if (path === `/tags/catalog?driver=${driver}&limit=500`)
      return { total: 1, tags: [{ driver, name: tag, address: '0', type }] }
    throw new Error(`Unexpected request: ${path}`)
  })
}

let assistantTools: typeof import('@/features/assistant/tools').assistantTools
let ApiErrorCtor: typeof import('@/api/client').ApiError

beforeEach(async () => {
  setActiveConnection({ instanceId: 'test', baseUrl: 'http://corec.test', secret: '' })
  useConnectionStore.getState().setConnected(true)
  post.mockReset().mockImplementation(async (_, init) => ({
    success: true,
    request_id: JSON.parse(String(init.body)).request_id,
  }))
  apiRequestMock.mockReset()
  const mod = await import('@/features/assistant/tools')
  assistantTools = mod.assistantTools
  const client = await import('@/api/client')
  ApiErrorCtor = client.ApiError
})

afterEach(() => {
  setActiveConnection(null)
  useConnectionStore.getState().setConnected(false)
  vi.clearAllMocks()
})

type Tool = ReturnType<typeof assistantTools>[number]

function spec(name: string): Tool {
  const found = assistantTools(true).find((t) => t.name === name)
  if (!found) throw new Error(`tool ${name} not registered`)
  return found
}

function body(res: { content: string }): Record<string, unknown> {
  return JSON.parse(res.content) as Record<string, unknown>
}

describe('tool execution: reads', () => {
  it('list_drivers maps the REST shape and counts the result', async () => {
    apiRequestMock.mockResolvedValue({
      drivers: [{ name: 'plc1', type: 'modbus', state: 2, last_error: '', tag_count: 7 }],
    })
    const res = await spec('list_drivers').execute({})
    expect(res.failed).toBeUndefined()
    expect(body(res).drivers).toEqual([
      { name: 'plc1', type: 'modbus', state: 2, last_error: '', tag_count: 7 },
    ])
    expect(String(res.summary)).toContain('1')
  })

  it('driver_status refuses an empty name without asking the server', async () => {
    const res = await spec('driver_status').execute({ name: '  ' })
    expect(res.failed).toBe(true)
    expect(apiRequestMock).not.toHaveBeenCalled()
  })

  it('list_tags treats {tags: null} as an answer, not a failure', async () => {
    // The per-driver route answers null for an unknown driver rather than 404.
    apiRequestMock
      .mockRejectedValueOnce(new ApiErrorCtor(404, 'Not Found'))
      .mockResolvedValueOnce({ tags: null })
    const res = await spec('list_tags').execute({ driver: 'ghost' })
    expect(res.failed).toBeUndefined()
    expect(body(res)).toMatchObject({ tags: {}, complete: false, matched: 0 })
    expect(res.evidence).toBe(false)
    expect(String(body(res).note)).toContain('ghost')
  })

  it('rejects invalid list limits and any read_tag limit before requesting points', async () => {
    const invalid = [0, -1, 51, 1.5, NaN, Infinity, null, undefined, true, false, '2', [], {}]
    for (const limit of invalid) {
      expect((await spec('list_tags').execute({ limit })).failed).toBe(true)
    }
    for (const limit of [1, null, undefined]) {
      const res = await spec('read_tag').execute({ driver: 'plc1', tag: 'sp', limit })
      expect(res.failed).toBe(true)
    }
    expect(apiRequestMock).not.toHaveBeenCalled()
  })

  it('applies the local limit without changing the negotiated listing profile', async () => {
    const items = [point('a'), point('b')]
    apiRequestMock.mockResolvedValue({
      scope: { driver: 'plc1' },
      matched: 2,
      truncated: false,
      items,
    })
    const res = await spec('list_tags').execute({ driver: 'plc1', limit: 1 })
    expect(apiRequestMock).toHaveBeenCalledWith('/tags/snapshot?driver=plc1', {
      headers: { Accept: 'application/json; profile=corec-point-list' },
    })
    expect(body(res)).toMatchObject({ matched: 2, returned: 1, complete: false })
    expect(body(res).tags).toEqual({ a: items[0] })
    expect(String(body(res).note)).toContain('1 of 2')
    expect(res.evidence).toBe(false)
    const all = await spec('list_tags').execute({ driver: 'plc1', limit: 50 })
    expect(body(all)).toMatchObject({ matched: 2, returned: 2, complete: true })
    expect(all.evidence).toBe(true)
  })

  it('filters the entire snapshot before applying the list limit', async () => {
    const points = [
      { ...point('temp0'), device: 'other' },
      { ...point('speed'), device: 'pump' },
      { ...point('temp1'), device: 'pump' },
      { ...point('temp2'), device: 'pump' },
    ]
    apiRequestMock.mockResolvedValue({ scope: { driver: '' }, complete: true, points })
    const res = await spec('list_tags').execute({ device: 'pump', tag: 'temp', limit: 1 })
    expect(apiRequestMock).toHaveBeenCalledWith('/tags/snapshot', undefined)
    expect(body(res)).toMatchObject({ matched: 2, returned: 1, complete: false })
    expect(body(res).tags).toEqual({ temp1: points[2] })
    expect(String(body(res).note)).toContain('1 of 2')
    expect(res.evidence).toBe(false)
  })

  it('keeps the exact match count for a truncated list; never uses its prefix for a search', async () => {
    const items = Array.from({ length: 50 }, (_, i) => point(`t${i}`, i))
    apiRequestMock.mockResolvedValue({
      scope: { driver: 'plc1' },
      matched: 30000,
      truncated: true,
      items,
    })
    const list = await spec('list_tags').execute({ driver: 'plc1' })
    expect(body(list)).toMatchObject({ matched: 30000, returned: 50, complete: false })
    expect(list.evidence).toBe(false)
    expect(String(body(list).note)).toContain('50 of 30000')
    const limited = await spec('list_tags').execute({ driver: 'plc1', limit: 3 })
    expect(body(limited)).toMatchObject({ matched: 30000, returned: 3, complete: false })
    expect(String(body(limited).note)).toContain('3 of 30000')
    expect(limited.evidence).toBe(false)
    for (const name of ['list_tags', 'read_tag']) {
      const result = await spec(name).execute({ driver: 'plc1', tag: 't999' })
      expect(result.failed).toBe(true)
      expect(apiRequestMock.mock.calls.at(-1)?.[1]).toBeUndefined()
    }
  })

  it('limits legacy tags without losing the partial snapshot warning', async () => {
    apiRequestMock
      .mockRejectedValueOnce(new ApiErrorCtor(404, 'Not Found'))
      .mockResolvedValueOnce({ tags: { a: point('a'), b: point('b') } })
    const res = await spec('list_tags').execute({ limit: 1 })
    expect(body(res)).toMatchObject({ matched: 2, returned: 1, complete: false })
    expect(String(body(res).note)).toContain('partial snapshot')
    expect(String(body(res).note)).toContain('1 of 2')
    expect(res.evidence).toBe(false)
  })

  it('list_tags caps a large snapshot and says how many it hid', async () => {
    const points = Array.from({ length: 60 }, (_, i) => point(`t${i}`, i))
    apiRequestMock.mockResolvedValue({ scope: { driver: '' }, complete: true, points })
    const res = await spec('list_tags').execute({})
    // matched counts the filter hits; returned counts the tags in this object.
    expect(body(res)).toMatchObject({ matched: 60, returned: 50, complete: false })
    expect(Object.keys(body(res).tags as object)).toHaveLength(50)
    expect(String(body(res).note)).toContain('50 of 60')
    expect(res.evidence).toBe(false)
  })

  it('read_tag returns exactly the named point, never the prefix neighbour', async () => {
    apiRequestMock.mockResolvedValue({
      scope: { driver: 'plc1' },
      complete: true,
      points: [point('sp'), point('sp1', 2)],
    })
    const res = await spec('read_tag').execute({ driver: 'plc1', tag: 'sp' })
    expect(Object.keys(body(res).tags as object)).toEqual(['sp'])
  })

  it('read_tag reports a miss as an empty map, not the neighbour', async () => {
    apiRequestMock.mockResolvedValue({
      scope: { driver: 'plc1' },
      complete: true,
      points: [point('sp1', 2)],
    })
    const res = await spec('read_tag').execute({ driver: 'plc1', tag: 'sp' })
    expect(body(res).tags).toEqual({})
    expect(String(res.summary)).toContain('no such point')
    expect(res.evidence).toBe(false)
  })

  it('keeps same-name points distinct across drivers, refuses ambiguous devices or a different driver', async () => {
    const points = [point('sp'), point('sp', 2, 'plc2')]
    apiRequestMock.mockResolvedValueOnce({ scope: { driver: '' }, complete: true, points })
    const all = body(await spec('list_tags').execute({ tag: 'sp' }))
    expect(Object.values(all.tags as object)).toEqual(points)
    expect(all.returned).toBe(2)
    for (const rows of [points, ['one', 'two'].map((device) => ({ ...point('sp'), device }))]) {
      apiRequestMock.mockResolvedValueOnce({
        scope: { driver: 'plc1' },
        complete: true,
        points: rows,
      })
      expect((await spec('read_tag').execute({ driver: 'plc1', tag: 'sp' })).failed).toBe(true)
    }
  })

  it('list_tags reports returned == tags.length, and matched == returned under the cap', async () => {
    // Counts must stay consistent with the payload: returned == tags.length,
    // matched == returned under the cap.
    const points = Array.from({ length: 7 }, (_, i) => point(`t${i}`, i))
    apiRequestMock.mockResolvedValue({ scope: { driver: '' }, complete: true, points })

    const res = await spec('list_tags').execute({})
    const b = body(res)
    expect(b.matched).toBe(7)
    expect(b.returned).toBe(7)
    expect(b.returned).toBe(Object.keys(b.tags as object).length)
    expect(b.note).toBeUndefined()
  })

  it('list_alerts filters by driver locally', async () => {
    apiRequestMock.mockResolvedValue({
      alerts: [
        {
          key: 'k1',
          rule: 'r1',
          driver: 'a',
          tag: 't',
          quality: 3,
          first_fired: '',
          last_fired: '',
          count: 1,
          acked: false,
        },
        {
          key: 'k2',
          rule: 'r2',
          driver: 'b',
          tag: 't',
          quality: 3,
          first_fired: '',
          last_fired: '',
          count: 2,
          acked: true,
        },
      ],
      history: [],
      active_count: 2,
      acked_count: 1,
    })
    const res = await spec('list_alerts').execute({ driver: 'b' })
    const alerts = body(res).alerts as { driver: string }[]
    expect(alerts).toHaveLength(1)
    expect(alerts[0].driver).toBe('b')
  })

  it('list_alerts counts the filtered set, and keeps the engine-wide total apart', async () => {
    // active_count/unacked_count describe the filtered set; total_active/
    // total_acked keep the engine-wide figures.
    apiRequestMock.mockResolvedValue({
      alerts: [
        {
          key: 'k1',
          rule: 'r1',
          driver: 'a',
          tag: 't',
          quality: 3,
          count: 1,
          acked: false,
          first_fired: '',
          last_fired: '',
        },
        {
          key: 'k2',
          rule: 'r2',
          driver: 'b',
          tag: 't',
          quality: 3,
          count: 2,
          acked: true,
          first_fired: '',
          last_fired: '',
        },
        {
          key: 'k3',
          rule: 'r3',
          driver: 'c',
          tag: 't',
          quality: 3,
          count: 5,
          acked: false,
          first_fired: '',
          last_fired: '',
        },
      ],
      history: [],
      active_count: 3,
      acked_count: 1,
    })

    const filtered = body(await spec('list_alerts').execute({ driver: 'b' }))
    expect(filtered.active_count).toBe(1) // the answer to "active for b"
    expect(filtered.acked_count).toBe(1)
    expect(filtered.total_acked).toBe(1)
    expect(filtered.unacked_count).toBe(0)
    expect(filtered.total_active).toBe(3) // the answer to "active anywhere"
    expect(filtered.alerts as unknown[]).toHaveLength(1)

    const unfiltered = body(await spec('list_alerts').execute({}))
    expect(unfiltered.active_count).toBe(3)
    expect(unfiltered.total_acked).toBe(1)
    expect(unfiltered.unacked_count).toBe(2)
    expect(unfiltered.total_active).toBe(3)
  })

  it('get_configs reads the secret-free projection, never the raw endpoint', async () => {
    apiRequestMock.mockResolvedValue({
      schema_version: '1',
      captured_at: '2026-11-29T05:00:00Z',
      config_digest: 'sha256:x',
      scope: 'all',
      redacted: ['global.api.secret'],
      drivers: [{ name: 'plc1', type: 'modbus', settings: { password: '<secret:set>' } }],
    })
    const res = await spec('get_configs').execute({})
    expect(res.failed).toBeUndefined()
    expect(String(apiRequestMock.mock.calls[0][0])).toBe('/configs/projection')
    expect(res.content).toContain('<secret:set>')
    expect(String(res.summary)).toContain('1 driver(s)')
    expect(String(res.summary)).toContain('1 redacted field(s)')
  })

  it('get_configs forwards scope and name to narrow the projection', async () => {
    apiRequestMock.mockResolvedValue({
      schema_version: '1',
      captured_at: '2026-11-29T05:00:00Z',
      config_digest: 'sha256:x',
      scope: 'drivers',
      redacted: [],
      drivers: [],
    })
    const res = await spec('get_configs').execute({ scope: 'drivers', name: 'plc 1' })
    expect(res.failed).toBeUndefined()
    const path = String(apiRequestMock.mock.calls[0][0])
    expect(path).toContain('scope=drivers')
    expect(path).toContain('name=plc+1')
  })

  it('validate_configs refuses an empty payload without asking the server', async () => {
    const res = await spec('validate_configs').execute({})
    expect(res.failed).toBe(true)
    expect(apiRequestMock).not.toHaveBeenCalled()
  })

  it('validate_configs passes the server verdict through', async () => {
    apiRequestMock.mockResolvedValue({ valid: false, error: 'driver x: address cannot be empty' })
    const res = await spec('validate_configs').execute({ payload: 'drivers: []' })
    expect(String(res.summary)).toContain('invalid')
    expect(JSON.stringify(body(res))).toContain('address cannot be empty')
  })
})

describe('tool execution: evidence reads', () => {
  const delivery = {
    since: '2026-01-01T00:00:00.123456789+08:00',
    fallback: 'http1',
    enqueued: 12,
    primary: 10,
    fallback_attempted: 2,
    fallback_delivered: 1,
    buffered: 0,
    replayed: 0,
    dropped: 1,
    events: [{ at: '2026-01-01T01:00:00Z', kind: 'dropped', points: 1 }],
  }

  it('list_transports maps the REST shape and counts the result', async () => {
    apiRequestMock.mockResolvedValue({
      transports: [
        {
          name: 'mqtt1',
          type: 'mqtt',
          state: 2,
          published: 10,
          failed: 1,
          received: 0,
          last_publish: 't',
          queue_size: 3,
          dropped_commands: 0,
          endpoint: 'ssl://broker:8883',
          delivery,
        },
      ],
    })
    const res = await spec('list_transports').execute({})
    expect(res.failed).toBeUndefined()
    expect(body(res).transports).toMatchObject([{ delivery }])
    expect(String(apiRequestMock.mock.calls[0][0])).toBe('/transports')
    expect(String(res.summary)).toContain('1 transport(s)')
  })

  it('validates delivery in list, detail, stats and snapshot before passing it to the model', async () => {
    const row = {
      name: 'mqtt1',
      type: 'mqtt',
      state: 2,
      published: 10,
      received: 0,
      failed: 1,
      last_publish: '',
      queue_size: 0,
      dropped_commands: 0,
      delivery,
    }
    const evidence = {
      id: 'ev-1',
      kind: 'transport_status',
      subject: row.name,
      captured_at: delivery.since,
      values: { state: 'connected', delivery },
    }
    const snapshot = {
      schema_version: '1',
      captured_at: delivery.since,
      subjects: [],
      evidence: [evidence],
      unavailable: [],
      truncated: false,
    }
    const invalid = { ...delivery, dropped: -1 }
    const badRow = { ...row, delivery: invalid }
    const badSnapshot = { ...snapshot, evidence: [{ ...evidence, values: { delivery: invalid } }] }
    for (const [name, value, badValue] of [
      ['list_transports', { transports: [row] }, { transports: [badRow] }],
      ['transport_status', row, badRow],
      [
        'get_stats',
        { status: 'running', transport_stats: { mqtt1: row } },
        { status: 'running', transport_stats: { mqtt1: badRow } },
      ],
      ['diagnostics_snapshot', snapshot, badSnapshot],
    ] as const) {
      apiRequestMock.mockResolvedValueOnce(value)
      const result = await spec(name).execute({ name: row.name })
      expect(body(result)).toMatchObject(
        name === 'list_transports' ? { transports: [{ delivery }] } : value,
      )
      apiRequestMock.mockResolvedValueOnce(badValue)
      expect((await spec(name).execute({ name: row.name })).failed).toBe(true)
    }
  })

  it('transport_status refuses an empty name without asking the server', async () => {
    const res = await spec('transport_status').execute({ name: '  ' })
    expect(res.failed).toBe(true)
    expect(apiRequestMock).not.toHaveBeenCalled()
  })

  it('failed_writes filters by driver and tag and forwards the source', async () => {
    apiRequestMock.mockResolvedValue({
      failed_writes: [
        {
          command: { driver: 'plc1', tag: 'temp', type: 'float32', value: 1 },
          error: 'e',
          failed_at: 't',
          attempts: 3,
        },
        {
          command: { driver: 'plc2', tag: 'temp', type: 'float32', value: 1 },
          error: 'e',
          failed_at: 't',
          attempts: 3,
        },
      ],
      count: 2,
    })
    const res = await spec('failed_writes').execute({
      driver: 'plc1',
      tag: 'temp',
      source: 'ingress',
    })
    expect(String(apiRequestMock.mock.calls[0][0])).toBe('/write/failed?source=ingress')
    expect(body(res).count).toBe(1)
    expect(body(res).failed_writes).toMatchObject([{ command: { driver: 'plc1', tag: 'temp' } }])
    expect(body(await spec('failed_writes').execute({ tag: 'tem' }))).toEqual({
      count: 0,
      failed_writes: [],
    })
    expect((await spec('failed_writes').execute({ driver: 42 })).failed).toBe(true)
  })

  it('diagnostics_snapshot forwards the window and include list', async () => {
    apiRequestMock.mockResolvedValue({
      schema_version: '1',
      captured_at: '2026-11-29T05:00:00Z',
      subjects: [],
      evidence: [],
      unavailable: [{ kind: 'alerts', reason: 'not implemented' }],
      truncated: false,
    })
    const res = await spec('diagnostics_snapshot').execute({
      driver: 'plc2',
      include: 'driver_status,alerts',
      limit: 5,
    })
    expect(res.failed).toBeUndefined()
    const path = String(apiRequestMock.mock.calls[0][0])
    expect(path).toContain('/diagnostics/snapshot?')
    expect(path).toContain('driver=plc2')
    expect(path).toContain('include=driver_status%2Calerts')
    expect(path).toContain('limit=5')
    expect(String(res.summary)).toContain('1 gap(s)')
  })

  it('get_stats and list_rules pass the engine counters through', async () => {
    apiRequestMock.mockResolvedValueOnce({ status: 'running', drivers: 2 })
    const stats = await spec('get_stats').execute({})
    expect(body(stats).status).toBe('running')

    apiRequestMock.mockResolvedValueOnce({
      rules: [
        {
          name: 'r1',
          match: 'x > 1',
          action: 'alert',
          target: 't',
          priority: 1,
          disabled: false,
          hit_count: 2,
          miss_count: 7,
          eval_errors: 0,
        },
      ],
    })
    const rules = await spec('list_rules').execute({})
    expect(body(rules).rules).toHaveLength(1)
    expect(String(rules.summary)).toContain('1 rule(s)')
  })
})

describe('tool execution: writes', () => {
  it('posts the normalized confirmed command with a request ID after a second route check', async () => {
    inventory('plc1')
    const result = await spec('write_tag').execute({
      driver: 'plc1',
      tag: 'sp',
      type: 'bool',
      value: true,
      raw: false,
      write_revision: 'plcA',
    })
    expect(result.failed).toBeUndefined()
    expect(apiRequestMock.mock.calls.filter(([path]) => path === '/drivers')).toHaveLength(2)
    const [path, opts] = post.mock.calls[0]
    expect(path).toBe('/write')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(String(opts.body))).toEqual({
      driver: 'plc1',
      tag: 'sp',
      type: 'bool',
      value: true,
      raw: false,
      write_revision: 'plcA',
      request_id: expect.any(String),
    })
  })

  it('write_tag distinguishes explicit engineering and raw units, and refuses omitted or stale fields', async () => {
    inventory('d', 't', 'int16')
    const base = { driver: 'd', tag: 't', type: 'int16', value: 5 }
    for (const args of [
      { ...base, raw: false },
      { ...base, write_revision: 'plcA' },
      { ...base, raw: true, write_revision: 'plcB' },
    ]) {
      expect(await spec('write_tag').execute(args)).toMatchObject({ outcome: 'unsent' })
    }
    expect(post).not.toHaveBeenCalled()
    for (const raw of [false, true]) {
      await spec('write_tag').execute({ ...base, raw, write_revision: 'plcA' })
      expect(JSON.parse(String(post.mock.calls.at(-1)?.[1].body))).toHaveProperty('raw', raw)
    }
    expect(post).toHaveBeenCalledTimes(2)
  })

  it.each([
    { type: 'int8', value: 128 },
    { type: 'uint16', value: 65536 },
    { type: 'bool', value: 'neither' },
    { type: 'bool', value: true, raw: 'true' },
  ])('rejects invalid arguments before a preview: %j', async (input) => {
    const result = await spec('write_tag').execute({
      driver: 'd',
      tag: 'sp',
      raw: false,
      write_revision: 'plcA',
      ...input,
    })
    expect(result).toMatchObject({ failed: true, outcome: 'unsent' })
    expect(apiRequestMock).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it.each([
    [{ success: false, error: 'not accepted' }, 'rejected'],
    [{ ok: true }, 'unknown'],
    [{ success: true, error: 'invalid' }, 'unknown'],
    [null, 'unknown'],
    [new DOMException('timeout', 'TimeoutError'), 'unknown'],
  ] as const)('does not claim success for %j', async (response, outcome) => {
    inventory()
    if (response instanceof DOMException) post.mockRejectedValueOnce(response)
    else
      post.mockImplementationOnce(
        async (_, init) =>
          response && { ...response, request_id: JSON.parse(String(init.body)).request_id },
      )
    const result = await spec('write_tag').execute({
      driver: 'd',
      tag: 'sp',
      type: 'bool',
      value: true,
      raw: false,
      write_revision: 'plcA',
    })
    expect(result).toMatchObject({ failed: true, outcome })
    expect(body(result).outcome).toBe(outcome)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('pause_driver POSTs to the driver it was given', async () => {
    apiRequestMock.mockResolvedValue(undefined)
    const res = await spec('pause_driver').execute({ name: 'plc1' })
    expect(String(apiRequestMock.mock.calls[0][0])).toBe('/drivers/plc1/pause')
    expect(res.failed).toBeUndefined()
  })

  it('ack_alert sends the key', async () => {
    apiRequestMock.mockResolvedValue(undefined)
    await spec('ack_alert').execute({ key: 'rule|drv|tag' })
    const [path, opts] = apiRequestMock.mock.calls[0] as [string, { body: string }]
    expect(path).toBe('/alerts/ack')
    expect(JSON.parse(opts.body)).toEqual({ key: 'rule|drv|tag' })
  })
})

describe('tool execution: refusals reach the independent receipt intact', () => {
  it('a read-only rejection arrives as the engine worded it, not "failed"', async () => {
    // Keep the engine refusal wording in the independent operation receipt.
    const engineSaid = 'tag "sp" is read-only (protect: read-only)'
    // Constructed the way apiRequest constructs it: the transport summary is
    // .message, the engine's sentence is the response body.
    inventory()
    post.mockRejectedValue(
      new ApiErrorCtor(
        400,
        'API request failed: 400 Bad Request',
        JSON.stringify({ error: engineSaid }),
      ),
    )

    const res = await spec('write_tag').execute({
      driver: 'd',
      tag: 'sp',
      type: 'bool',
      value: true,
      raw: false,
      write_revision: 'plcA',
    })

    expect(res.failed).toBe(true)
    expect(res.toolError).toBe(engineSaid)
    expect(String(body(res).error)).toBe(engineSaid)
  })

  it('a 429 keeps its status and Retry-After reason', async () => {
    const engineSaid = 'tag "sp" is write-paced (write-min-interval 200ms)'
    inventory()
    post.mockRejectedValue(
      new ApiErrorCtor(
        429,
        'API request failed: 429 Too Many Requests',
        JSON.stringify({ error: engineSaid }),
      ),
    )

    const res = await spec('write_tag').execute({
      driver: 'd',
      tag: 'sp',
      type: 'bool',
      value: true,
      raw: false,
      write_revision: 'plcA',
    })

    expect(res.failed).toBe(true)
    expect(res.outcome).toBe('rejected')
    expect(res.toolError).toContain('write-paced')
    expect(String(res.toolError)).toContain('200ms')
  })

  it('a non-Api error still carries its message', async () => {
    apiRequestMock.mockRejectedValue(new Error('network down'))
    const res = await spec('list_drivers').execute({})
    expect(res.failed).toBe(true)
    expect(res.toolError).toBe('network down')
  })

  it('a huge payload is clipped and says so', async () => {
    // get_configs hands back the whole projection as JSON; one bloated settings
    // map reproduces the shape a real large installation has.
    apiRequestMock.mockResolvedValue({
      schema_version: '1',
      captured_at: '2026-11-29T05:00:00Z',
      config_digest: 'sha256:x',
      scope: 'all',
      redacted: [],
      drivers: [{ name: 'plc1', type: 'modbus', settings: { blob: 'x'.repeat(70 * 1024) } }],
    })
    const res = await spec('get_configs').execute({})
    // "Clipped" means: shorter than the input, and no longer than the cap
    // once the notice is counted.
    expect(new TextEncoder().encode(res.content).length).toBeLessThanOrEqual(64 * 1024)
    expect(res.content.length).toBeLessThan(70 * 1024)
    expect(res.content).toContain('truncated')
    expect(res.content).toContain('narrow the query')
  })
})
