import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getReceipts } from '@/api/writeReceipts'
import { writeScope } from '@/api/writeTarget'
import { BatchWritePanel } from '@/components/admin/BatchWritePanel'
import { WriteReceipts } from '@/components/admin/WriteReceipts'
import { DeadLetterReplayList } from '@/components/monitor/DeadLetterReplayList'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'
import { InstanceRoute } from '@/test/InstanceRoute'
import { connectWrites, destinations, mockWriteServer } from '@/test/writeServer'

vi.setConfig({ testTimeout: 15_000 })
let server: ReturnType<typeof mockWriteServer>
let connection: ReturnType<typeof connectWrites>
const entries = [true, false].map((raw) => ({
  command: {
    driver: 'plc2',
    tag: 'temp',
    type: 'float32' as const,
    value: 120,
    raw,
    source: 'command',
    remote: 'caller',
    request_id: 'old',
  },
  error: 'driver unavailable',
  attempts: 1,
  failed_at: '2026-01-01T00:00:00Z',
}))

function renderPanel(mode: 'single' | 'batch' | 'alerts' | 'engine' = 'batch', stale = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: 3 } },
  })
  return render(
    <QueryClientProvider client={client}>
      <InstanceRoute page="admin/write">
        {mode === 'alerts' || mode === 'engine' ? (
          <DeadLetterReplayList
            source={mode === 'engine' ? 'engine' : undefined}
            deadLetters={entries}
            commandRetryCount={4}
            isError={stale}
            dataUpdatedAt={10000}
            error={null}
            isFetching={false}
            isLoading={false}
            onRefresh={vi.fn()}
          />
        ) : (
          <BatchWritePanel options={destinations} single={mode === 'single'} />
        )}
        {mode !== 'alerts' && <WriteReceipts />}
      </InstanceRoute>
    </QueryClientProvider>,
  )
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}
function fill(index: number, point: 'temp' | 'pump', value: string) {
  const change = (label: RegExp, value: string) =>
    fireEvent.change(screen.getAllByLabelText(label)[index], { target: { value } })
  change(/Target Driver/, point === 'temp' ? 'plc2' : 'plc1')
  if (point === 'pump')
    fireEvent.change(screen.getByLabelText('Device'), { target: { value: 'meter-02' } })
  change(/Tag Name/, point)
  change(/Target Value/, value)
}
async function previewBatch() {
  fill(0, 'temp', '42.5')
  click('Add Row')
  fill(1, 'pump', 'true')
  click('Submit Batch')
  expect(await screen.findByText('Confirm Batch Write')).toBeInTheDocument()
  expect(screen.getByText('[plc1/meter-02] pump = true (bool)')).toBeInTheDocument()
  expect(screen.getByText('[plc2] temp = 42.5 (float32)')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
  expect(server.post).not.toHaveBeenCalled()
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(() => {
  connection = connectWrites()
  server = mockWriteServer()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  setActiveConnection(null)
})

describe('BatchWritePanel', () => {
  it('adds and removes rows and connects the first invalid field to its error', async () => {
    renderPanel()
    expect(screen.getByRole('button', { name: 'Remove row' })).toBeDisabled()
    click('Add Row')
    expect(screen.getAllByRole('button', { name: 'Remove row' })).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove row' })[1])
    click('Submit Batch')
    expect(screen.getByLabelText('Target Driver')).toHaveAccessibleDescription(
      'Row 1: driver and tag are required',
    )
    await waitFor(() => expect(screen.getByLabelText('Target Driver')).toHaveFocus())
    expect(server.post).not.toHaveBeenCalled()
  })

  it('requires explicit confirmation, keeps row order and counts driver refusal separately', async () => {
    server.post.mockImplementationOnce(async (request_id) =>
      Response.json({ success: false, error: 'controller busy', request_id }),
    )
    renderPanel()
    await previewBatch()
    click('Write All')
    expect(await screen.findByText(/1 confirmed · 1 refused/)).toBeInTheDocument()
    expect(screen.getByText(/controller busy/)).toBeInTheDocument()
    expect(server.requests.map((r) => r.body)).toEqual([
      {
        driver: 'plc2',
        tag: 'temp',
        type: 'float32',
        value: 42.5,
        write_revision: 'installed2',
        request_id: expect.any(String),
      },
      {
        driver: 'plc1',
        device: 'meter-02',
        tag: 'pump',
        type: 'bool',
        value: true,
        write_revision: 'installed1',
        request_id: expect.any(String),
      },
    ])
    const [a, b] = server.requests
    expect(a.body.request_id).not.toBe(b.body.request_id)
    expect(
      screen.getAllByRole('link', { name: /View write history/ })[1].getAttribute('href'),
    ).toContain(`request_id=${b.body.request_id}&driver=plc1&tag=pump&device=meter-02`)
    expect(screen.getByDisplayValue('42.5')).toBeInTheDocument()
  })

  it.each([
    'back',
    'switch',
    'credentials',
    'address',
    'proxy',
    'reconnect',
    'pagehide',
    'disconnect',
    'unmount',
  ])('stops unsent rows on %s, preserves original receipts', async (reason) => {
    const view = renderPanel()
    const scope = writeScope()
    let release!: (response: Response) => void
    server.post.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    )
    await previewBatch()
    click('Write All')
    await waitFor(() => expect(server.requests).toHaveLength(1))
    await act(async () => {
      switch (reason) {
        case 'back':
          window.dispatchEvent(new PopStateEvent('popstate'))
          break
        case 'switch':
          connectWrites()
          break
        case 'credentials':
          setActiveConnection({ ...connection, secret: 'other' })
          break
        case 'address':
          setActiveConnection({ ...connection, baseUrl: 'http://other.test' })
          break
        case 'proxy':
          setActiveConnection({ ...connection, useProxy: 'direct' })
          break
        case 'reconnect':
          setActiveConnection({ ...connection })
          break
        case 'disconnect':
          useConnectionStore.getState().setConnected(false)
          useConnectionStore.getState().setConnected(true)
          break
        case 'pagehide':
          window.dispatchEvent(new Event('pagehide'))
          break
        case 'unmount':
          view.unmount()
          break
      }
      release(Response.json({ success: true, request_id: server.requests[0].body.request_id }))
    })
    await waitFor(() =>
      expect(getReceipts(scope).map((r) => r.state)).toEqual(['confirmed', 'unsent']),
    )
    expect(server.requests.map((r) => r.target)).toEqual([connection.baseUrl])
    if (reason !== 'unmount') view.unmount()
    connectWrites()
    expect(getReceipts(writeScope())).toEqual([])
    setActiveConnection(connection)
    renderPanel()
    expect(screen.getByText(/1 confirmed · 0 refused · 0 unknown · 1 not sent/)).toBeInTheDocument()
    expect(JSON.stringify(getReceipts(scope))).not.toContain(connection.secret)
  })

  it('keeps a single-write input and reports unknown without retry', async () => {
    server.post.mockRejectedValueOnce(new Error('network lost'))
    renderPanel('single')
    fill(0, 'temp', '44')
    click('Next: confirm write')
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Write' }))
    expect(await screen.findByText(/Result unknown/)).toBeInTheDocument()
    expect(screen.getByDisplayValue('44')).toBeInTheDocument()
    expect(server.post).toHaveBeenCalledTimes(1)
  })

  it.each([
    {},
    { success: false, outcome_unknown: true, error: 'request timed out' },
    { success: true, outcome_unknown: true },
    { success: false, outcome_unknown: 'false' },
    { success: true, outcome_unknown: null },
  ])('stops after an unknown acknowledgement %j, without retry', async (response) => {
    server.post.mockImplementationOnce(async (request_id) =>
      Response.json({ ...response, request_id }),
    )
    renderPanel()
    await previewBatch()
    click('Write All')
    expect(
      await screen.findByText(/0 confirmed · 0 refused · 1 unknown · 1 not sent/),
    ).toBeInTheDocument()
    expect(screen.getByText(/Check the audit and field state/)).toBeVisible()
    expect(getReceipts(writeScope()).map((row) => row.state)).toEqual(['unknown', 'unsent'])
    expect(screen.getByRole('link', { name: /View write history/ })).toHaveAttribute(
      'href',
      expect.stringContaining(`request_id=${server.requests[0].body.request_id}`),
    )
    expect(server.post).toHaveBeenCalledTimes(1)
  })
})

describe('Replay safety', () => {
  it.each(['alerts', 'engine'] as const)(
    'preserves raw and engineering semantics through %s',
    async (surface) => {
      renderPanel(surface)
      fireEvent.click(screen.getAllByRole('checkbox')[0])
      click('Replay Selected (2)')
      expect(await screen.findByText(/Expected encoder input: 120 ·/)).toBeInTheDocument()
      expect(screen.getByText(/Expected encoder input: 1100 ·/)).toBeInTheDocument()
      expect(server.requests).toHaveLength(0)
      click('Replay Selected')
      expect(await screen.findByText(/2 confirmed · 0 refused/)).toBeInTheDocument()
      expect(server.requests.map((r) => r.body)).toEqual(
        [true, false].map((raw) => ({
          driver: 'plc2',
          tag: 'temp',
          value: 120,
          type: 'float32',
          raw,
          write_revision: 'installed2',
          request_id: expect.any(String),
        })),
      )
      expect(screen.getAllByText('Latest replay in this tab')).toHaveLength(2)
    },
  )
  it.each(['alerts', 'engine'] as const)(
    'shows the driver refusal on the original %s record',
    async (surface) => {
      server.post.mockImplementationOnce(async (request_id) =>
        Response.json({ success: false, error: 'motor lockout', request_id }),
      )
      renderPanel(surface)
      fireEvent.click(screen.getAllByRole('button', { name: 'Replay Command' })[0])
      fireEvent.click(await screen.findByRole('button', { name: i18n.t('write.replayConfirm') }))
      expect(await screen.findByText(/0 confirmed · 1 refused/)).toBeVisible()
      expect(screen.getAllByText(/motor lockout/)).toHaveLength(2)
      expect(screen.getByText('Latest replay in this tab')).toBeVisible()
      expect(server.post).toHaveBeenCalledTimes(1)
    },
  )
  it('stops remaining replays on browser Back during the first request', async () => {
    server.post.mockImplementationOnce(async (request_id) => {
      window.dispatchEvent(new PopStateEvent('popstate'))
      return Response.json({ success: true, request_id })
    })
    renderPanel('alerts')
    fireEvent.click(screen.getAllByRole('checkbox')[0])
    click('Replay Selected (2)')
    fireEvent.click(await screen.findByRole('button', { name: 'Replay Selected' }))
    expect(
      await screen.findByText(/1 confirmed · 0 refused · 0 unknown · 1 not sent/),
    ).toBeInTheDocument()
    expect(server.requests).toHaveLength(1)
  })
  it('preserves stale records and disables replay', () => {
    renderPanel('alerts', true)
    expect(screen.getByRole('alert')).toHaveTextContent(/Last verified/)
    expect(screen.getAllByRole('button', { name: 'Replay Command' })[0]).toBeDisabled()
    expect(screen.getAllByText('driver unavailable')).toHaveLength(2)
  })
})
