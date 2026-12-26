// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { probeConnection } from '@/api/connectionProbe'
import { probeOneInstance, useHomepageProbe } from '@/features/home/useHomepageProbe'
import { useInstanceStore } from '@/stores/instanceStore'
import type { CoreCInstance } from '@/types/models'

const instance: CoreCInstance = {
  id: 'one',
  name: 'Plant',
  baseUrl: 'http://plant.local',
  secret: 'secret-one',
  useProxy: 'proxy',
  createdAt: '',
  sortOrder: 1,
}
const json = (data: unknown, status = 200) => Response.json(data, { status })
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const store = useInstanceStore.getState
const stats = {
  status: 'running',
  drivers: 1,
  transports: 0,
  rules: 0,
  total_read: 57,
  driver_stats: {
    d: {
      name: 'd',
      type: 'plc',
      state: 2,
      read_count: 4,
      error_count: 0,
      tag_count: 1,
      endpoint: 'private-url',
      last_error: 'sensitive-detail',
    },
  },
}

beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.useFakeTimers()
  useInstanceStore.setState({ instances: [instance], probing: {}, probeErrors: {} })
  request.mockReset().mockImplementation(async (url) => {
    if (url.endsWith('/stats')) return json(stats)
    if (url.endsWith('/healthz/ready')) return json({ status: 'ready' })
    return json({}, 503)
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('homepage probe', () => {
  it('polls only authenticated stats and public readiness, with no credentials on public endpoints', async () => {
    renderHook(useHomepageProbe)
    await tick()
    expect(store().probeErrors.one).toBeNull()
    const info = store().getInstance('one')?.lastKnownInfo
    expect(info).toMatchObject({
      readiness: 'ready',
      stats: { total_read: 57, driver_stats: { d: { name: 'd' } } },
    })
    expect(JSON.stringify(info)).not.toMatch(/private-url|sensitive-detail/)
    expect(new Headers(request.mock.calls[0][1]?.headers).get('Authorization')).toBe(
      'Bearer secret-one',
    )
    expect(new Headers(request.mock.calls[1][1]?.headers).has('Authorization')).toBe(false)
    await tick(15_000)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      '/corec-proxy/stats',
      '/corec-proxy/healthz/ready',
      '/corec-proxy/stats',
      '/corec-proxy/healthz/ready',
    ])
  })

  it.each([401, 403, 503])(
    'rejects /stats %i even with a public version and readiness',
    async (status) => {
      request.mockImplementationOnce(async () => json({}, status))
      await probeOneInstance(instance.id)
      expect(store().probeErrors.one).toBe(status === 503 ? 'unavailable' : 'unauthorized')
      expect(store().getInstance('one')?.lastConnectedAt).toBeUndefined()
    },
  )

  it('does not let an optional version failure or a not-ready verdict deny authenticated access', async () => {
    request.mockImplementation(async (url) =>
      url.endsWith('/stats')
        ? json({ ...stats, offline_buffer: { state: 'degraded' } })
        : json({ status: 'not_ready' }, 503),
    )
    const result = await probeConnection(instance, new AbortController().signal, true)
    expect(result).toMatchObject({ ok: true, info: { buffer: 'degraded', readiness: 'not_ready' } })
  })

  it('bounds optional enrichment even if a request ignores abort', async () => {
    request.mockImplementation((url) => {
      if (url.endsWith('/stats')) return Promise.resolve(json(stats))
      if (url.endsWith('/healthz/ready')) return Promise.resolve(json({ status: 'ready' }))
      return new Promise(() => {})
    })
    const probe = probeConnection(instance, new AbortController().signal, true)
    await tick(1500)
    expect(await probe).toMatchObject({ ok: true, info: { readiness: 'ready' } })
  })

  it('distinguishes a malformed stats page, a network error and a timeout', async () => {
    request.mockImplementationOnce(async () => new Response('<html/>'))
    await probeOneInstance('one')
    expect(store().probeErrors.one).toBe('unavailable')
    request.mockRejectedValueOnce(new TypeError('network unavailable'))
    await probeOneInstance('one')
    expect(store().probeErrors.one).toBe('unreachable')
    request.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Timeout', 'AbortError')),
          )
        }),
    )
    const pending = probeOneInstance('one')
    await tick(8000)
    await pending
    expect(store().probeErrors.one).toBe('timeout')
  })

  it('aborts on unmount and ignores late successes even if fetch ignores abort', async () => {
    let release!: (response: Response) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const hook = renderHook(useHomepageProbe)
    hook.unmount()
    expect(request.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true)
    release(json(stats))
    await tick()
    expect(store().probing.one).toBe(false)
    expect(store().probeErrors.one).toBeUndefined()
  })

  it('ignores out-of-order responses, including across edits, retries, deletion and re-addition', async () => {
    await probeOneInstance('one')
    let release!: (response: Response) => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const old = probeOneInstance('one')
    store().updateInstance('one', {
      baseUrl: 'http://new',
      useProxy: 'direct',
      secret: 'new-key-1',
    })
    expect(store().getInstance('one')?.lastKnownInfo).toBeUndefined()
    request.mockImplementationOnce(async () => json({}, 401))
    await probeOneInstance('one')
    expect(request.mock.calls[4][0]).toBe('http://new/stats')
    expect(new Headers(request.mock.calls[4][1]?.headers).get('Authorization')).toBe(
      'Bearer new-key-1',
    )
    release(json(stats))
    await old
    expect(store().probeErrors.one).toBe('unauthorized')
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const retry = probeOneInstance('one')
    await probeOneInstance('one')
    release(json({}, 401))
    await retry
    expect(store().probeErrors.one).toBeNull()
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const deleted = probeOneInstance('one')
    store().deleteInstance('one')
    store().importInstances(JSON.stringify([instance]))
    release(json(stats))
    await deleted
    expect(store().getInstance('one')?.lastKnownInfo).toBeUndefined()
  })

  it('skips deferred, keyless and unknown instances', async () => {
    useInstanceStore.setState({
      instances: [
        { ...instance, connectLater: true },
        { ...instance, id: 'two', secret: '' },
      ],
    })
    renderHook(useHomepageProbe)
    await probeOneInstance('unknown')
    await tick(30_000)
    expect(request).not.toHaveBeenCalled()
  })
})
