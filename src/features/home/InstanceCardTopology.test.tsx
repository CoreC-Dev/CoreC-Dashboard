// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InstanceCard } from '@/features/home/InstanceCard'
import i18n from '@/i18n'
import { useInstanceStore } from '@/stores/instanceStore'
import type { CoreCInstance } from '@/types/models'

const t = i18n.t.bind(i18n)
const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const instance: CoreCInstance = {
  id: 'abc',
  name: 'Plant',
  baseUrl: 'http://local',
  secret: 'key-first',
  createdAt: '',
  sortOrder: 1,
  useProxy: 'direct',
  lastConnectedAt: '2026-01-02T00:02:03Z',
  lastKnownInfo: {
    status: 'running',
    readiness: 'not_ready',
    buffer: 'unavailable',
    stats: {
      drivers: 0,
      transports: 0,
      rules: 0,
      total_read: 0,
      total_publish: 0,
      total_errors: 0,
      total_dropped: 0,
      points_per_sec: 0,
    },
  },
}

function Card() {
  const target = useInstanceStore((s) => s.instances[0])
  return (
    <MemoryRouter>
      <InstanceCard instance={target} onEdit={vi.fn()} />
    </MemoryRouter>
  )
}

beforeEach(() => {
  useInstanceStore.setState({ instances: [instance], probeErrors: { abc: null }, probing: {} })
  vi.stubGlobal('fetch', request)
  request.mockReset()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function expand() {
  fireEvent.click(screen.getByText(t('instanceCard.topology')))
  await waitFor(() => expect(request).toHaveBeenCalled())
}

describe('home status and on-demand topology', () => {
  it('shows a running process with offline protection unavailable, impact and a direct diagnostic link, not idle', () => {
    render(<Card />)
    expect(
      screen.getByText(`${t('instances.running')} · ${t('instances.bufferUnavailable')}`),
    ).toBeInTheDocument()
    expect(screen.getByText(t('instances.bufferImpact'))).toBeInTheDocument()
    expect(screen.queryByText(t('instances.idle'))).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: t('instances.diagnose') })).toHaveAttribute(
      'href',
      '/corec/abc/admin/diagnostics',
    )
    expect(request).not.toHaveBeenCalled()
    act(() =>
      useInstanceStore.getState().setProbeResult('abc', true, {
        ...instance.lastKnownInfo,
        readiness: 'ready',
        buffer: undefined,
      }),
    )
    expect(screen.getByText(t('instances.idle'))).toBeInTheDocument()
    expect(screen.queryByText(t('instances.bufferImpact'))).not.toBeInTheDocument()
  })

  it('counts same-named points separately and never renders raw rules, values or addresses', async () => {
    request.mockImplementation(async (url) =>
      url.endsWith('/rules')
        ? Response.json({
            rules: [
              {
                name: 'r1',
                action: 'forward',
                disabled: false,
                hit_count: 3,
                match: 'sensitive-match',
                target: 'sensitive-target',
              },
            ],
          })
        : Response.json({
            scope: { driver: '' },
            complete: true,
            points: [
              { driver: 'a', device: 'unit', tag: 'temp', value: 'sensitive-value' },
              { driver: 'b', device: 'unit', tag: 'temp', value: 'sensitive-value' },
            ],
          }),
    )
    render(<Card />)
    expect(request).not.toHaveBeenCalled()
    await expand()
    expect(await screen.findByText(t('instanceCard.points', { count: 2 }))).toBeInTheDocument()
    expect(screen.getByText('r1')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('sensitive-')
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'http://local/tags/snapshot',
      'http://local/rules',
    ])
    act(() => useInstanceStore.getState().setProbeResult('abc', true, instance.lastKnownInfo))
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('marks a legacy name map as partial and never shows a zero for an unavailable count', async () => {
    request.mockImplementation(async (url) =>
      url.endsWith('/tags')
        ? Response.json({ tags: { temp: { driver: 'a', tag: 'temp' } } })
        : Response.json({}, { status: 404 }),
    )
    render(<Card />)
    await expand()
    expect(
      await screen.findByText(t('instanceCard.partialPoints', { count: 1 })),
    ).toBeInTheDocument()
    request.mockImplementation(async () => Response.json({}, { status: 503 }))
    fireEvent.click(screen.getByRole('button', { name: t('common.refresh') }))
    expect(await screen.findByText(t('instanceCard.pointsUnknown'))).toBeInTheDocument()
    expect(screen.queryByText(t('instanceCard.points', { count: 0 }))).not.toBeInTheDocument()
  })

  it('clears all protected card information if a detail request is unauthorized', async () => {
    request.mockImplementation(async () => Response.json({}, { status: 401 }))
    render(<Card />)
    await expand()
    expect(await screen.findByText(t('instances.probeUnauthorized'))).toBeInTheDocument()
    expect(screen.queryByText(t('instanceCard.topology'))).not.toBeInTheDocument()
    expect(useInstanceStore.getState().instances[0].lastKnownInfo).toBeUndefined()
  })
})
