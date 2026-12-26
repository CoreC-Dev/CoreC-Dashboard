// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { TransportTestSender } from '@/components/admin/TransportTestSender'
import { TransportWizard } from '@/features/admin/TransportWizard'
import i18n from '@/i18n'
import { useConfigStore } from '@/stores/configStore'
import type { TransportStatus } from '@/types/transport'

vi.setConfig({ testTimeout: 15_000 })

const target: TransportStatus = {
  name: 'notify-slack',
  type: 'notify',
  endpoint: 'slack',
  test_target: 'relay.example:443',
  test_target_id: 'sender-1',
  state: 2,
  published: 0,
  failed: 0,
  received: 0,
  last_publish: '',
  queue_size: 0,
  dropped_commands: 0,
}
const connection = {
  instanceId: 'a',
  baseUrl: 'https://edge.example:9090',
  secret: '',
  useProxy: 'direct',
} as const
const fetchMock = vi.fn<typeof fetch>()

function renderSender(transport = target) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: 2 } } })
  const view = (status: TransportStatus) => (
    <QueryClientProvider client={qc}>
      <TransportTestSender transport={status} />
    </QueryClientProvider>
  )
  const utils = render(view(transport))
  return (status: TransportStatus) => utils.rerender(view(status))
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  setActiveConnection(connection)
})
afterEach(() => {
  cleanup()
  setActiveConnection(null)
  vi.unstubAllGlobals()
  useConfigStore.getState().reset()
})

describe('TransportTestSender', () => {
  it('confirms the current site, channel and receiver; cancellation and target changes do not send', () => {
    const change = renderSender()
    click('Send test notification')
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent('edge.example:9090')
    expect(dialog).toHaveTextContent('notify-slack (slack)')
    expect(dialog).toHaveTextContent('relay.example:443')
    expect(dialog).toHaveTextContent('test-notification = 1')
    expect(dialog).toHaveTextContent('cannot be undone')
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    click('Cancel')
    click('Send test notification')
    change({ ...target, test_target_id: 'sender-2' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    [true, 'sent', /Test notification sent/],
    [false, 'suppressed', /Not sent: cooldown/],
    [false, 'rejected', /receiver rejected/],
    [false, 'unknown', /Delivery unknown/],
    [true, undefined, /Delivery unknown/],
    [false, 'sent', /Delivery unknown/],
    ['true', 'sent', /Delivery unknown/],
  ] as const)('requires a consistent receipt: ok=%s, outcome=%s', async (ok, outcome, message) => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ ok, outcome, message: 'test notification sent' }),
    )
    renderSender()
    click('Send test notification')
    expect(fetchMock).not.toHaveBeenCalled()
    click('Send now')
    expect(await screen.findByText(message)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'https://edge.example:9090/transports/notify-slack/test?target_id=sender-1',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('never retries an unknown result', async () => {
    fetchMock.mockRejectedValueOnce(new Error('timeout'))
    renderSender()
    click('Send test notification')
    click('Send now')
    expect(await screen.findByText(/Delivery unknown/)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('ignores a late response after switching receivers and disables a second send while pending', async () => {
    let resolve: (result: Response) => void = () => {}
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((done) => {
        resolve = done
      }),
    )
    const change = renderSender()
    click('Send test notification')
    click('Send now')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send test notification' })).toBeDisabled(),
    )
    change({ ...target, test_target: 'other.example', test_target_id: 'sender-2' })
    await act(async () => resolve(Response.json({ ok: true, outcome: 'sent' })))
    expect(screen.queryByText(/Test notification sent/)).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('will not send with a stale site approval or a missing notification target', async () => {
    const change = renderSender()
    click('Send test notification')
    setActiveConnection({ ...connection, instanceId: 'b' })
    await act(async () => click('Send now'))
    expect(fetchMock).not.toHaveBeenCalled()
    change({ ...target, test_target: undefined, test_target_id: undefined })
    expect(screen.getByRole('button', { name: 'Send test notification' })).toBeDisabled()
  })

  it('reports stale target rejection and never retries the POST', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'target changed' }, { status: 409 }))
    renderSender()
    click('Send test notification')
    click('Send now')
    expect(await screen.findByText(/Target changed/)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('cancels a data send if the endpoint changed during confirmation', async () => {
    const data = {
      ...target,
      type: 'http',
      endpoint: 'https://first.example',
      test_target: undefined,
      test_target_id: undefined,
    }
    fetchMock.mockResolvedValueOnce(Response.json({ ...data, endpoint: 'https://second.example' }))
    renderSender(data)
    click('Send test point')
    click('Send now')
    expect(await screen.findByText(/Target changed/)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[1]?.method).not.toBe('POST')
  })

  it('rechecks a generic point target and never claims external delivery', async () => {
    const data = {
      ...target,
      name: 'data',
      type: 'http',
      endpoint: 'https://user:pass@test.example/private?key=secret',
      test_target: undefined,
      test_target_id: undefined,
    }
    fetchMock
      .mockResolvedValueOnce(Response.json(data))
      .mockResolvedValueOnce(Response.json({ ok: true, outcome: 'accepted' }))
    renderSender(data)
    click('Send test point')
    expect(screen.getByRole('alertdialog')).toHaveTextContent('test.example')
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(/pass|private|secret/)
    click('Send now')
    expect(await screen.findByText(/External delivery is not confirmed/)).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST')
  })

  it('wizard explains real sends are available after apply', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <TransportWizard open onOpenChange={vi.fn()} />
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByText('MQTT'))
    click('Next')
    expect(await screen.findByText(/confirm a real test send/)).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
