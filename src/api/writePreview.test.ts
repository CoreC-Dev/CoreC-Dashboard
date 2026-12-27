import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getWriteHistoryFiltered, writeTag } from '@/api/endpoints'
import { loadDestinations, prepareWrite, prepareWrites, writePreview } from '@/api/writePreview'
import { getReceipts, writeRequestId } from '@/api/writeReceipts'
import { captureWriteTarget, isWriteTargetCurrent, writeScope } from '@/api/writeTarget'
import { writeFailureKind } from '@/lib/writeValidation'
import { connectWrites, mockWriteServer } from '@/test/writeServer'

const pump = {
  driver: 'plc1',
  device: 'meter-02',
  tag: 'pump',
  value: ' trUe ',
  type: 'bool' as const,
}
const temp = { driver: 'plc2', tag: 'temp', type: 'float32' as const, value: 12.5 }
let server: ReturnType<typeof mockWriteServer>
beforeEach(() => {
  connectWrites()
  server = mockWriteServer()
})
afterEach(() => {
  vi.unstubAllGlobals()
  setActiveConnection(null)
})

describe('write confirmation and dispatch', () => {
  it('normalizes once, binds a receipt to a one-shot command and never sends caller fields', async () => {
    const input = { ...pump, source: 'command', request_id: 'old', remote: 'caller' }
    const target = captureWriteTarget()
    const command = await prepareWrite(input, target)
    input.value = 'false'
    expect(Object.isFrozen(command)).toBe(true)
    expect(command.value).toBe(true)
    expect(writePreview(command)?.destination.current?.value).toBe(false)
    expect(JSON.stringify(target)).not.toContain('FAKE-BEARER')
    expect(server.post).not.toHaveBeenCalled()
    server.post.mockImplementationOnce(async () =>
      Response.json({ success: true, request_id: writeRequestId(command) }),
    )
    const result = await writeTag(command)
    await expect(writeTag(command)).rejects.toMatchObject({ kind: 'unsent' })
    expect(result).toEqual({ success: true, request_id: expect.stringMatching(/^[a-f0-9]{32}$/) })
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].body).toEqual({
      ...pump,
      value: true,
      request_id: result.request_id,
      write_revision: 'installed1',
    })
    expect(getReceipts(target.scope)).toMatchObject([
      { state: 'confirmed', requestId: result.request_id, command },
    ])
  })

  it.each([
    [
      200,
      { success: false, request_id: 'echo', error: 'drive locked' },
      'rejected',
      'drive locked',
    ],
    [200, { success: false, request_id: 'echo' }, 'rejected', ''],
    [200, { success: true }, 'unknown'],
    [200, { success: false }, 'unknown'],
    [200, { success: true, request_id: 'echo', extra: true }, 'unknown'],
    [429, { error: 'pacing' }, 'rejected', 'pacing'],
    [400, { message: 'no payload' }, 'rejected', 'HTTP 400'],
    [403, { error: 'access denied' }, 'rejected', 'access denied'],
    [200, { success: 'false', request_id: 'echo' }, 'unknown'],
    [200, { error: 'missing acknowledgement', request_id: 'echo' }, 'unknown'],
    [200, { success: true, request_id: 'unrelated' }, 'unknown'],
    [200, { success: true, error: 'conflict', request_id: 'echo' }, 'unknown'],
    [200, null, 'unknown'],
    [204, null, 'unknown'],
    [408, {}, 'unknown'],
    [503, { error: 'upstream failed' }, 'unknown'],
  ] as const)(
    'classifies %i %j and records %s without retry',
    async (status, response, state, reason?: string) => {
      server.post.mockImplementationOnce(async (request_id) => {
        if (status === 204) return new Response(null, { status })
        const echo = response && 'request_id' in response && response.request_id === 'echo'
        return Response.json(echo ? { ...response, request_id } : response, { status })
      })
      const error = await writeTag(pump).catch((err: unknown) => err)
      expect(writeFailureKind(error)).toBe(state)
      if (reason !== undefined) expect(error).toMatchObject({ reason })
      expect(server.post).toHaveBeenCalledTimes(1)
      expect(getReceipts(writeScope())).toMatchObject([{ state }])
    },
  )

  it('blocks a replacement driver even when tag metadata is unchanged', async () => {
    const target = captureWriteTarget()
    const prepared = await prepareWrite(pump, target)
    server.drivers[0].write_revision = 'replacement'
    await expect(writeTag(prepared)).rejects.toMatchObject({
      kind: 'unsent',
      issue: 'routeChanged',
    })
    server.drivers[0].write_revision = ''
    await expect(prepareWrite(pump, target)).rejects.toMatchObject({ kind: 'unsent' })
    expect(server.requests).toHaveLength(0)
  })

  it('treats a server-side route conflict after recheck as unsent, not retryable', async () => {
    const target = captureWriteTarget()
    const prepared = await prepareWrite(pump, target)
    server.post.mockResolvedValueOnce(new Response(null, { status: 412 }))
    await expect(writeTag(prepared)).rejects.toMatchObject({
      kind: 'unsent',
      issue: 'routeChanged',
    })
    expect(server.requests).toHaveLength(1)
    expect(getReceipts(target.scope)[0].state).toBe('unsent')
  })

  it('does not disclose credentials, transport bodies or command provenance on refusal', async () => {
    const error = 'busy FAKE-BEARER; token=PRIVATE bearer PRIVATE'
    server.post.mockImplementationOnce(async (request_id) =>
      Response.json({ success: false, error, request_id }),
    )
    await expect(writeTag(pump)).rejects.toThrow(/busy/)
    expect(JSON.stringify(getReceipts(writeScope()))).not.toMatch(/FAKE-BEARER|PRIVATE/)
  })

  it('keeps timeouts unknown with one submitted attempt', async () => {
    server.post.mockRejectedValueOnce(
      Object.assign(new Error('FAKE-BEARER'), { name: 'AbortError' }),
    )
    const error = await writeTag(temp).catch((err: unknown) => err)
    expect(writeFailureKind(error)).toBe('unknown')
    expect(JSON.stringify(error)).not.toContain('FAKE-BEARER')
    expect(server.requests).toHaveLength(1)
  })

  it.each([
    'address',
    'offset',
    'scale',
    'protect',
    'device',
    'route',
    'capability',
    'complete',
    'duplicate',
    'disconnect',
    'type',
  ])('rejects a changed %s before POST', async (field) => {
    const command = await prepareWrite(pump, captureWriteTarget())
    switch (field) {
      case 'address':
        server.tags[0].address = '3'
        break
      case 'offset':
        server.tags[0].offset = 10
        break
      case 'scale':
        server.tags[0].scale = 10
        break
      case 'protect':
        server.tags[0].protect = 'read-only'
        break
      case 'device':
        server.points[1].device = 'meter-03'
        break
      case 'route':
        server.drivers[0].write_route = 'driver-tag'
        break
      case 'capability':
        server.drivers[0].can_write = false
        break
      case 'complete':
        server.complete = false
        break
      case 'duplicate':
        server.tags.push(server.tags[0])
        break
      case 'disconnect':
        server.drivers[0].state = 3
        break
      case 'type':
        server.tags[0].type = 'string'
        break
    }
    await expect(writeTag(command)).rejects.toMatchObject({ kind: 'unsent' })
    expect(server.requests).toEqual([])
    expect(getReceipts(writeScope())[0].state).toBe('unsent')
  })

  it('validates every row before staging, including device identity and safe integer bounds', async () => {
    const target = captureWriteTarget()
    for (const invalid of [
      { ...pump, device: '' },
      { ...temp, device: 'meter-01' },
      { ...pump, value: '2' },
      { ...temp, type: 'uint64' as const, value: '9007199254740992' },
    ]) {
      await expect(prepareWrites([pump, invalid], target)).rejects.toMatchObject({ kind: 'unsent' })
    }
    expect(server.requests).toEqual([])
  })

  it('checks a scaled integer target against its encoded width while preserving the engineering command type', async () => {
    const target = captureWriteTarget()
    server.tags[1].type = 'int8'
    server.points[2].type = 'int8'
    const engineering = { ...temp, type: 'float64' as const }
    const prepared = await prepareWrite(engineering, target)
    expect(writePreview(prepared)?.raw).toBe(25)
    await expect(prepareWrite({ ...engineering, value: 23 }, target)).rejects.toMatchObject({
      issue: 'invalidRaw',
    })
    await expect(prepareWrite({ ...engineering, value: 12.55 }, target)).rejects.toMatchObject({
      issue: 'invalidRaw',
    })
    await expect(prepareWrite({ ...engineering, raw: true }, target)).rejects.toMatchObject({
      issue: 'routeChanged',
    })
    await writeTag(prepared)
    expect(server.requests[0].body).toMatchObject({ type: 'float64', value: 12.5 })
  })

  it('does not infer access when a driver lacks route metadata or has ambiguous devices', async () => {
    server.drivers[1].write_route = ''
    server.drivers[0].write_route = 'driver-tag'
    expect(await loadDestinations(captureWriteTarget())).toEqual([])
  })

  it('rejects a dismissed approval between staging and dispatch, even at the same address', async () => {
    const ctrl = new AbortController()
    const target = captureWriteTarget(ctrl.signal)
    const prepared = await prepareWrite(temp, target)
    ctrl.abort()
    expect(isWriteTargetCurrent(target)).toBe(false)
    await expect(writeTag(prepared)).rejects.toMatchObject({ kind: 'unsent' })
    expect(server.requests).toEqual([])
    setActiveConnection(null)
    expect(() => captureWriteTarget()).toThrow()
  })
})

it('sends the request ID filter and retains bounded history metadata', async () => {
  const response = {
    writes: [],
    count: 0,
    limit: 100,
    capacity: 1000,
    total: 0,
    has_more: false,
    persistence_configured: true,
  }
  const fetch = vi.fn().mockResolvedValue(Response.json(response))
  vi.stubGlobal('fetch', fetch)
  expect(
    await getWriteHistoryFiltered({
      request_id: 'cmd:01',
      driver: 'plc1',
      tag: 'pump',
      limit: 100,
    }),
  ).toEqual(response)
  const query = new URL(fetch.mock.calls[0][0], 'http://test').searchParams
  expect(query.get('request_id')).toBe('cmd:01')
})
