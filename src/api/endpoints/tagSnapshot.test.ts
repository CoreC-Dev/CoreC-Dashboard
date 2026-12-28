import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getPointList, getTagSnapshot } from '@/api/endpoints/tagSnapshot'
import { tagKey } from '@/lib/tagExplorer'

const conn = {
  instanceId: 'test',
  secret: '',
  baseUrl: 'http://example.test',
  useProxy: 'direct',
} as const
const point = {
  driver: 'plc +1',
  device: '',
  tag: 'temperature',
  timestamp: '2026-01-01T00:00:00.123456789+08:00',
  quality: 0,
  type: 'float64',
  value: 22.5,
}
const body = { scope: { driver: '' }, complete: true, points: [point] }
const request = vi.fn<typeof fetch>()

beforeEach(() => {
  setActiveConnection(conn)
  vi.stubGlobal('fetch', request.mockReset())
})
afterEach(() => {
  setActiveConnection(null)
  vi.unstubAllGlobals()
})

describe('bounded point listing', () => {
  const listing = { scope: body.scope, matched: 1, truncated: false, items: [point] }
  it('negotiates only on a listing request and never accepts it for reconciliation', async () => {
    request.mockImplementation(async () => Response.json(listing))
    await expect(getPointList('')).resolves.toEqual({ items: [point], matched: 1, complete: true })
    expect(new Headers(request.mock.calls[0][1]?.headers).get('Accept')).toBe(
      'application/json; profile=corec-point-list',
    )
    await expect(getTagSnapshot()).rejects.toThrow()
    expect(new Headers(request.mock.calls[1][1]?.headers).has('Accept')).toBe(false)
  })

  it('rejects a hybrid envelope even when both the snapshot and listing look complete', async () => {
    request.mockImplementation(async () => Response.json({ ...body, ...listing }))
    await expect(getTagSnapshot()).rejects.toThrow()
    await expect(getPointList('')).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each([
    { driver: undefined },
    { driver: '' },
    { driver: '  ' },
    { device: '\t' },
    { tag: undefined },
    { tag: '' },
    { tag: '  ' },
    { value: undefined },
  ])('rejects a malformed point in either envelope %#', async (change) => {
    const invalid = { ...point, ...change }
    request.mockResolvedValueOnce(Response.json({ ...body, points: [invalid] }))
    request.mockResolvedValueOnce(Response.json({ ...listing, items: [invalid] }))
    await expect(getTagSnapshot()).rejects.toThrow()
    await expect(getPointList('')).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('preserves a null value and empty device in either envelope', async () => {
    const nullable = { ...point, value: null }
    request.mockResolvedValueOnce(Response.json({ ...body, points: [nullable] }))
    request.mockResolvedValueOnce(Response.json({ ...listing, items: [nullable] }))
    expect((await getTagSnapshot()).points).toEqual([nullable])
    expect((await getPointList('')).items).toEqual([nullable])
  })

  it.each([
    { matched: 2 },
    { truncated: true },
    { matched: 100, truncated: true },
    { scope: { driver: 'another' } },
    { matched: 2, items: [point, point] },
    { items: null, points: [point], complete: true },
  ])('does not downgrade malformed coverage or scope %#', async (change) => {
    request.mockResolvedValueOnce(Response.json({ ...listing, ...change }))
    await expect(getPointList('')).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('GET /tags/snapshot', () => {
  it('encodes a single driver and preserves its scope', async () => {
    const scope = { driver: point.driver }
    request.mockResolvedValueOnce(Response.json({ ...body, scope }))
    const data = await getTagSnapshot(point.driver)
    expect(request.mock.calls[0][0]).toBe(`${conn.baseUrl}/tags/snapshot?driver=plc+%2B1`)
    expect(data).toMatchObject({ ...body, scope })
  })

  it('keeps delimiter-containing names distinct and normalizes omitted device names', async () => {
    const a = { ...point, driver: 'one::two', device: 'three' }
    const b = { ...point, driver: 'one', device: 'two::three' }
    request.mockResolvedValueOnce(Response.json({ ...body, points: [a, b] }))
    expect((await getTagSnapshot()).points).toEqual([a, b])
    expect(tagKey(a)).not.toBe(tagKey(b))
    expect(tagKey({ ...point, device: undefined })).toBe(tagKey(point))
  })

  it.each([
    { ...body, scope: { driver: 'other' } },
    { ...body, scope: { driver: '', tag: 'temperature' } },
    { ...body, complete: 'yes' },
    { ...body, points: null },
    { ...body, points: [{ ...point, timestamp: 'invalid' }] },
    { ...body, points: [point, { ...point, device: undefined }] },
  ])('rejects malformed or ambiguous snapshot %# without a fallback', async (response) => {
    request.mockResolvedValueOnce(Response.json(response))
    await expect(getTagSnapshot()).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('checks the driver of every returned point', async () => {
    request.mockResolvedValueOnce(Response.json({ ...body, scope: { driver: 'another' } }))
    await expect(getTagSnapshot('another')).rejects.toThrow(/outside/)
  })

  it.each([404, 501])('uses legacy data only as a partial seed on %i', async (status) => {
    request.mockResolvedValueOnce(new Response(null, { status }))
    request.mockResolvedValueOnce(Response.json({ tags: { temperature: point } }))
    await expect(getTagSnapshot()).resolves.toMatchObject({ ...body, complete: false })
    expect(request.mock.calls[1][0]).toBe(`${conn.baseUrl}/tags`)
  })

  it.each([401, 403, 500])('does not hide HTTP %i', async (status) => {
    request.mockResolvedValueOnce(new Response(null, { status }))
    await expect(getTagSnapshot()).rejects.toMatchObject({ status })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])(
    'discards a late response after switching instances (legacy: %s)',
    async (legacy) => {
      if (legacy) request.mockResolvedValueOnce(new Response(null, { status: 501 }))
      request.mockImplementationOnce(async () => {
        setActiveConnection({ ...conn, instanceId: 'other' })
        return Response.json(legacy ? { tags: { temperature: point } } : body)
      })
      await expect(getTagSnapshot()).rejects.toThrow(/connection changed/)
    },
  )

  it('accepts the same connection after a probe updates the instance record', async () => {
    request.mockImplementationOnce(async () => {
      setActiveConnection({ ...conn })
      return Response.json(body)
    })
    await expect(getTagSnapshot()).resolves.toMatchObject(body)
  })

  it('never falls back against another instance', async () => {
    request.mockImplementationOnce(async () => {
      setActiveConnection({ ...conn, instanceId: 'other' })
      return new Response(null, { status: 404 })
    })
    await expect(getTagSnapshot()).rejects.toMatchObject({ status: 404 })
    expect(request).toHaveBeenCalledTimes(1)
  })
})
