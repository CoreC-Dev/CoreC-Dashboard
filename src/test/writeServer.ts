import { vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import type { WriteDestination } from '@/api/writePreview'
import { useConnectionStore } from '@/stores/connectionStore'

let sequence = 0
export function connectWrites() {
  const connection = {
    instanceId: 'inst-1',
    baseUrl: `http://plant-${++sequence}.test`,
    secret: 'FAKE-BEARER',
  }
  setActiveConnection(connection)
  useConnectionStore.getState().setConnected(true)
  return connection
}

export const destinations: WriteDestination[] = [
  {
    driver: 'plc1',
    tag: 'pump',
    device: 'meter-01',
    revision: 'installed1',
    type: 'bool',
    route: 'device-tag',
    address: '1',
    scale: 1,
    offset: 0,
  },
  {
    driver: 'plc1',
    tag: 'pump',
    device: 'meter-02',
    revision: 'installed1',
    type: 'bool',
    route: 'device-tag',
    address: '1',
    scale: 1,
    offset: 0,
  },
  {
    driver: 'plc2',
    tag: 'temp',
    type: 'float32',
    route: 'driver-tag',
    revision: 'installed2',
    address: '2',
    scale: 0.1,
    offset: 10,
  },
]

export const drivers = [
  {
    name: 'plc1',
    state: 2,
    can_write: true,
    write_route: 'device-tag',
    write_revision: 'installed1',
  },
  {
    name: 'plc2',
    state: 2,
    can_write: true,
    write_route: 'driver-tag',
    write_revision: 'installed2',
  },
]

/** REST fixtures for previews and revalidation. No network access. */
export function mockWriteServer() {
  const requests: { body: Record<string, unknown>; target: string | null }[] = []
  const server = {
    requests,
    complete: true,
    drivers: structuredClone(drivers),
    tags: destinations.slice(1).map(({ driver, tag, address, type, scale, offset }) => ({
      driver,
      name: tag,
      address,
      type,
      scale,
      offset,
      protect: 'read-write',
    })),
    points: destinations.map(({ driver, device, tag, type }) => ({
      driver,
      device,
      tag,
      type,
      value: type === 'bool' ? false : 10,
      quality: 0,
      timestamp: '2026-01-01T00:00:00Z',
    })),
    post: vi.fn(async (request_id: string) => Response.json({ success: true, request_id })),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const { pathname, searchParams } = new URL(url, 'http://test')
      const driver = searchParams.get('driver') || ''
      const matches = (row: { driver: string }) => !driver || driver === row.driver
      if (pathname.endsWith('/tags/catalog')) {
        const tags = server.tags.filter(matches)
        return Response.json({ tags, total: tags.length })
      }
      if (pathname.endsWith('/tags/snapshot'))
        return Response.json({
          scope: { driver },
          complete: server.complete,
          points: server.points.filter(matches),
        })
      if (pathname.endsWith('/drivers')) return Response.json({ drivers: server.drivers })
      if (pathname.endsWith('/write') && init.method === 'POST') {
        const body = JSON.parse(String(init.body))
        requests.push({
          body,
          target: new Headers(init.headers).get('X-CoreC-Target'),
        })
        return server.post(body.request_id)
      }
      throw new Error('Unexpected HTTP request')
    }),
  )
  return server
}
