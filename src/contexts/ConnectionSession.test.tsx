// @vitest-environment jsdom
import { useQueryClient } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { apiRequest } from '@/api/client'
import { ConnectionGate } from '@/components/layout/ConnectionGate'
import { ConnectionProvider } from '@/contexts/ConnectionContext'
import i18n from '@/i18n'
import { useInstanceStore } from '@/stores/instanceStore'

const t = i18n.t.bind(i18n)
const action = vi.fn()
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const json = (status = 200) =>
  Response.json({ status: 'running', drivers: 2, transports: 1 }, { status })
const target = {
  id: 'a',
  name: 'Alpha',
  baseUrl: 'http://local',
  secret: 'key-first',
  useProxy: 'proxy' as const,
  createdAt: '',
  sortOrder: 1,
}

function Editor() {
  const client = useQueryClient()
  const [draft, setDraft] = useState('')
  return (
    <>
      <input
        aria-label="draft"
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value)
          client.setQueryData(['private'], e.target.value)
        }}
      />
      <span>{client.getQueryData<string>(['private'])}</span>
      <button type="button" onClick={action}>
        save
      </button>
      {createPortal(
        <button type="button" onClick={action}>
          portal
        </button>,
        document.body,
      )}
    </>
  )
}

const tree = (id = 'a') => (
  <MemoryRouter>
    <ConnectionProvider instanceId={id}>
      <ConnectionGate>
        <Editor />
      </ConnectionGate>
    </ConnectionProvider>
  </MemoryRouter>
)
async function tick(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock
    .mockReset()
    .mockImplementation(async (url) =>
      url.endsWith('/stats') ? json() : Response.json({ status: 'ready' }),
    )
  action.mockClear()
  useInstanceStore.setState({
    instances: [target, { ...target, id: 'b', name: 'Beta', baseUrl: 'http://beta.local' }],
    probing: {},
    probeErrors: {},
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('active session isolation', () => {
  it('retains work but blocks ordinary and portalled actions during a transient failure, then retries', async () => {
    render(tree())
    await tick()
    const editor = screen.getByLabelText('draft')
    fireEvent.change(editor, { target: { value: 'in progress' } })
    const generation = getConnectionGeneration()
    await tick(15_000)
    expect(getConnectionGeneration()).toBe(generation)
    fetchMock.mockImplementationOnce(async () => json(503))
    await tick(15_000)
    expect(getActiveConnection()).toBeNull()
    expect(screen.getByRole('dialog')).toHaveTextContent(t('connection.staleTitle'))
    expect(screen.getByText(t('instances.probeUnavailable'))).toBeInTheDocument()
    expect(editor.closest('[inert]')).toBeTruthy()
    fireEvent.click(screen.getByText('save'))
    fireEvent.click(screen.getByText('portal'))
    expect(action).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: t('common.retry') }))
    await tick()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByLabelText('draft')).toBe(editor)
    expect(editor).toHaveValue('in progress')
    expect(getActiveConnection()?.instanceId).toBe('a')
    fireEvent.click(screen.getByText('save'))
    expect(action).toHaveBeenCalledTimes(1)
  })

  it('locks on a direct 401 despite a late successful probe and never restores cached data on reauth', async () => {
    render(tree())
    await tick()
    fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'private value' } })
    let complete!: (response: Response) => void
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve
        }),
    )
    await tick(15_000)
    fetchMock.mockImplementationOnce(async () => json(401))
    await act(async () => {
      await expect(apiRequest('/private')).rejects.toMatchObject({ status: 401 })
    })
    expect(getActiveConnection()).toBeNull()
    expect(screen.queryByText('private value')).not.toBeInTheDocument()
    expect(screen.queryByText('portal')).not.toBeInTheDocument()
    expect(useInstanceStore.getState().getInstance('a')?.lastKnownInfo).toBeUndefined()
    complete(json())
    const calls = fetchMock.mock.calls.length
    await tick(30_000)
    expect(fetchMock.mock.calls).toHaveLength(calls)
    expect(screen.getByText(t('connection.authExpiredTitle'))).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(t('instances.secretToken')), {
      target: { value: target.secret },
    })
    fireEvent.click(screen.getByRole('button', { name: t('connection.reconnect') }))
    expect(screen.queryByLabelText('draft')).not.toBeInTheDocument()
    await tick()
    expect(screen.getByLabelText('draft')).toHaveValue('')
    expect(screen.queryByText('private value')).not.toBeInTheDocument()
  })

  it('does not reuse a previous successful session on a credential, mode or instance switch', async () => {
    const { rerender } = render(tree())
    await tick()
    fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'private value' } })
    let complete!: (response: Response) => void
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve
        }),
    )
    act(() => useInstanceStore.getState().updateInstance('a', { useProxy: 'direct' }))
    expect(screen.queryByLabelText('draft')).not.toBeInTheDocument()
    expect(getActiveConnection()).toBeNull()
    expect(fetchMock.mock.calls.some(([url]) => url === 'http://local/stats')).toBe(true)
    act(() => useInstanceStore.getState().updateInstance('a', { secret: 'replacement' }))
    await tick()
    expect(getActiveConnection()?.secret).toBe('replacement')
    rerender(tree('b'))
    expect(screen.queryByLabelText('draft')).not.toBeInTheDocument()
    complete(json(401))
    await tick()
    expect(screen.getByLabelText('draft')).toHaveValue('')
    expect(screen.queryByText('private value')).not.toBeInTheDocument()
    expect(getActiveConnection()?.instanceId).toBe('b')
  })

  it('rejects a first 503 even with a last successful home probe', async () => {
    useInstanceStore.getState().setProbeResult('a', true, { version: 'private-version' })
    fetchMock.mockImplementationOnce(async () => json(503))
    render(tree())
    await tick()
    expect(screen.getByText(t('instances.probeUnavailable'))).toBeInTheDocument()
    expect(screen.queryByLabelText('draft')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
