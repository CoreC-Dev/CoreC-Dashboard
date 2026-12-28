// @ts-expect-error — Vitest runs in Node; the browser project omits Node types.
import { readFileSync } from 'node:fs'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getTagSnapshot } from '@/api/endpoints/tagSnapshot'
import { useTagExplorerStream } from '@/hooks/useTagExplorerStream'
import { tagKey } from '@/lib/tagExplorer'
import { readingFor } from '@/lib/tagInventory'
import { dataPointSchema } from '@/types/tagSnapshot'

const dir = import.meta.env.COREC_DATA_FIXTURES
let receive: (frame: unknown) => void
vi.mock('@/api/websocket', () => ({
  CoreCWebSocket: class {
    constructor(_path: string, _params: unknown, onMessage: typeof receive) {
      receive = onMessage
    }
    destroy() {}
  },
}))

afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.unstubAllGlobals()
})

it.skipIf(!dir)('reconciles CoreC same-name points across REST and WebSocket', async () => {
  const raw = (name: string): string => readFileSync(`${dir}/${name}.json`, 'utf8')
  const baseUrl = 'http://corec.test'
  setActiveConnection({ instanceId: 'snapshot', baseUrl, secret: '', useProxy: 'direct' })
  let file = 'points'
  vi.stubGlobal('fetch', async (url: string) => {
    expect(url).toBe(`${baseUrl}/tags/snapshot`)
    return new Response(raw(file), { headers: { 'content-type': 'application/json' } })
  })
  const first = await getTagSnapshot()
  expect(first.complete).toBe(true)
  expect(first.points.map((p) => [p.driver, p.tag])).toEqual([
    ['plc-a', 'temp'],
    ['plc-b', 'temp'],
  ])
  const { result, rerender } = renderHook(
    (snapshot) => useTagExplorerStream({ snapshot, selectedDriver: 'all' }),
    { initialProps: first },
  )
  const points = () => result.current.tags.readings.map(({ point }) => point)
  expect(points()).toEqual(first.points)
  const update = dataPointSchema.parse(JSON.parse(raw('point-update')))
  expect(update).toMatchObject({ driver: 'plc-b', tag: 'temp' })
  act(() => receive(update))
  await vi.waitFor(() => expect(readingFor(result.current.tags, tagKey(update))?.flashTick).toBe(1))
  rerender(await getTagSnapshot())
  expect(points()).toEqual([first.points[0], update])
  file = 'points-removed'
  const removed = await getTagSnapshot()
  expect(removed.complete).toBe(true)
  expect(removed.points.map((p) => p.driver)).toEqual(['plc-a'])
  rerender(removed)
  expect(points()).toEqual(removed.points)
  expect(readingFor(result.current.tags, tagKey(update))).toBeUndefined()
})
