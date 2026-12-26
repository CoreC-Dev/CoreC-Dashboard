// @vitest-environment jsdom
// Regression: the driver/transport detail pages' quick-edit reload
// button must open the shared ConfigApplyConfirmationDialog (the SAME gate
// as the list pages) before any PUT /configs fires — validation on preview,
// no write before explicit confirmation, verbatim error kept in-dialog on failure.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { DriverDetailPage } from '@/features/admin/DriverDetailPage'
import { TransportDetailPage } from '@/features/admin/TransportDetailPage'
import i18n from '@/i18n'
import { useConnectionStore } from '@/stores/connectionStore'

// Suite timeout raised above the 5s default for heavy render load.
vi.setConfig({ testTimeout: 15_000 })

vi.mock('@/api/endpoints', () => ({
  getRules: vi.fn().mockResolvedValue({ rules: [] }),
  getDriver: vi.fn().mockResolvedValue({
    name: 'plc1',
    type: 'modbus-tcp',
    state: 2,
    last_read: '0001-01-01T00:00:00Z',
    last_error: '',
    tag_count: 2,
    read_count: 10,
    error_count: 0,
    reconnect_count: 0,
  }),
  getTagSnapshot: vi.fn().mockResolvedValue({
    scope: { driver: 'plc1' },
    complete: true,
    startedAt: 0,
    points: [],
  }),
  getTransport: vi.fn().mockResolvedValue({
    name: 'mqtt-out',
    type: 'mqtt',
    state: 2,
    published: 5,
    failed: 0,
    received: 0,
    last_publish: '0001-01-01T00:00:00Z',
    queue_size: 0,
    dropped_commands: 0,
  }),
  validateConfigs: vi.fn().mockResolvedValue({ valid: true, env_materialization: false }),
  updateConfigs: vi.fn().mockResolvedValue(undefined),
  getConfigsRaw: vi
    .fn()
    .mockResolvedValue(
      [
        'drivers:',
        '  - name: plc1',
        '    type: modbus-tcp',
        '    settings:',
        '      host: 192.168.1.100',
        '      port: 502',
        'transports:',
        '  - name: mqtt-out',
        '    type: mqtt',
        '    settings:',
        '      broker: tcp://broker.local:1883',
        '      port: 1883',
      ].join('\n'),
    ),
}))

import * as api from '@/api/endpoints'

function renderAt(path: string, client?: QueryClient) {
  const qc =
    client ??
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, refetchInterval: false, staleTime: Infinity },
        mutations: { retry: false },
      },
    })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/corec/:id/admin/drivers/:name" element={<DriverDetailPage />} />
          <Route path="/corec/:id/admin/transports/:name" element={<TransportDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  useConnectionStore.getState().setConnected(true)
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  vi.clearAllMocks()
})

// vitest runs without globals:true — @testing-library/react's auto-cleanup
// never registers; clean the DOM explicitly between tests.
afterEach(() => {
  cleanup()
})

describe('detail-page quick-edit reload confirmation gate', () => {
  it('driver detail: unchanged and reverted values skip review, a real edit preserves the full source', async () => {
    const yaml = `# retained
drivers:
  - name: plc1
    type: modbus-tcp
    settings: {host: '192.168.1.100', port: 502} # server
    tags: [{name: t1, address: "40001", type: float32}]
transports: []
`
    const expected = yaml.replace('192.168.1.100', '10.0.0.99')
    vi.mocked(api.getConfigsRaw).mockResolvedValueOnce(yaml)
    renderAt('/corec/inst-1/admin/drivers/plc1')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Toggle edit configuration section' }),
    )
    const host = await screen.findByDisplayValue('192.168.1.100')
    const port = screen.getByDisplayValue('502')
    const preview = screen.getByRole('button', { name: 'Preview & hot-reload' })
    expect(preview).toBeDisabled()
    fireEvent.change(port, { target: { value: '503' } })
    expect(preview).toBeEnabled()
    fireEvent.change(port, { target: { value: '0502' } })
    expect(preview).toBeDisabled()
    fireEvent.click(preview)
    expect(api.validateConfigs).not.toHaveBeenCalled()
    expect(api.updateConfigs).not.toHaveBeenCalled()
    fireEvent.change(host, { target: { value: '10.0.0.99' } })
    fireEvent.click(preview)

    // The SHARED apply dialog opens — with the engine-suspend warning and
    // the YAML diff — and only the read-only check has been sent.
    expect(await screen.findByText('Apply Configuration Changes')).toBeTruthy()
    expect(screen.getByText(/pauses data collection/)).toBeTruthy()
    expect(api.validateConfigs).toHaveBeenCalledExactlyOnceWith(expected, undefined)
    expect(api.updateConfigs).not.toHaveBeenCalled()

    // Diff shows the edited value on the "after" side.
    expect(screen.getAllByText(/10\.0\.0\.99/).length).toBeGreaterThan(0)

    // Explicit confirm → exactly one PUT with the merged full config.
    const confirm = screen.getByRole('button', { name: 'Confirm & hot-reload' })
    await waitFor(() => expect(confirm).toBeEnabled())
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(api.updateConfigs).toHaveBeenCalledExactlyOnceWith({
        payload: expected,
        ifMatch: undefined,
      }),
    )

    // Dialog closes on success; the card shows the success status.
    await waitFor(() => expect(screen.queryByText('Apply Configuration Changes')).toBeNull())
    expect(await screen.findByText('Config applied and hot-reloaded.')).toBeTruthy()
    expect(preview).toBeDisabled()
    expect(api.validateConfigs).toHaveBeenCalledTimes(1)
  })

  it('pins the edited entity and full-document version, then disables retry and shows the conflict diff', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    const yaml = await api.getConfigsRaw()
    const remote = yaml
      .replace('192.168.1.100', '192.168.1.101')
      .replace('broker.local', 'new.local')
    vi.mocked(api.getConfigsRaw)
      .mockImplementationOnce(async (onVersion) => {
        onVersion?.('"edited"')
        return yaml
      })
      .mockImplementationOnce(async (onVersion) => {
        onVersion?.('"newer"')
        return remote
      })
      .mockResolvedValueOnce(remote)
    vi.mocked(api.updateConfigs).mockRejectedValueOnce(new ApiError(412, 'stale'))
    renderAt('/corec/inst-1/admin/drivers/plc1', qc)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Toggle edit configuration section' }),
    )
    const host = await screen.findByDisplayValue('192.168.1.100')
    fireEvent.change(host, { target: { value: '10.0.0.99' } })
    await act(async () => {
      await qc.refetchQueries({ queryKey: ['configsRaw'] })
    })
    expect(screen.getByDisplayValue('10.0.0.99')).toBe(host)
    fireEvent.click(screen.getByRole('button', { name: 'Preview & hot-reload' }))
    const confirm = await screen.findByRole('button', { name: 'Confirm & hot-reload' })
    await waitFor(() => expect(confirm).toBeEnabled())
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toMatch(/latest server configuration/),
    )
    expect(screen.getAllByText(/new\.local/).length).toBeGreaterThan(0)
    expect(confirm.hasAttribute('disabled')).toBe(true)
    expect(api.updateConfigs).toHaveBeenCalledTimes(1)
    expect(api.updateConfigs).toHaveBeenCalledWith({
      ifMatch: '"edited"',
      payload: expect.stringContaining('broker.local'),
    })
    expect(vi.mocked(api.updateConfigs).mock.calls[0][0].payload).toContain('10.0.0.99')
  })

  it('blocks unsafe patches of invalid server YAML before preflight or PUT', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    vi.mocked(api.getConfigsRaw).mockResolvedValueOnce('drivers: [')
    renderAt('/corec/inst-1/admin/drivers/plc1', qc)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Toggle edit configuration section' }),
    )
    const preview = screen.getByRole('button', { name: 'Preview & hot-reload' })
    expect(preview).toBeDisabled()
    expect(screen.getByRole('status').textContent).toMatch(
      /could not be applied without risking unrelated YAML changes/,
    )
    expect(api.validateConfigs).not.toHaveBeenCalled()
    expect(api.updateConfigs).not.toHaveBeenCalled()
  })

  it('blocks edits that would also modify a YAML alias outside the driver', async () => {
    vi.mocked(api.getConfigsRaw).mockResolvedValueOnce(`drivers:
  - name: plc1
    type: modbus-tcp
    settings: &shared {host: 192.168.1.100, port: 502}
other: *shared
`)
    renderAt('/corec/inst-1/admin/drivers/plc1')
    fireEvent.click(
      await screen.findByRole('button', { name: 'Toggle edit configuration section' }),
    )
    const host = await screen.findByDisplayValue('192.168.1.100')
    fireEvent.change(host, { target: { value: '10.0.0.99' } })
    const preview = screen.getByRole('button', { name: 'Preview & hot-reload' })
    fireEvent.click(preview)
    expect(screen.getByText(/risking unrelated YAML changes/)).toBeVisible()
    expect(host).toHaveValue('10.0.0.99')
    expect(preview).toBeDisabled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.validateConfigs).not.toHaveBeenCalled()
    expect(api.updateConfigs).not.toHaveBeenCalled()
  })

  it('driver detail: a failed reload keeps the dialog open with the verbatim error', async () => {
    vi.mocked(api.updateConfigs).mockRejectedValueOnce(new Error('engine busy'))
    renderAt('/corec/inst-1/admin/drivers/plc1')

    fireEvent.click(
      await screen.findByRole('button', { name: 'Toggle edit configuration section' }),
    )
    fireEvent.change(await screen.findByDisplayValue('192.168.1.100'), {
      target: { value: '192.168.1.101' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Preview & hot-reload' }))
    const confirm = await screen.findByRole('button', { name: 'Confirm & hot-reload' })
    await waitFor(() => expect(confirm).toBeEnabled())
    fireEvent.click(confirm)

    // The dialog stays open and surfaces the server error in place.
    expect(await screen.findByText(/Check the server state before trying again:/)).toBeTruthy()
    expect(screen.getAllByText('engine busy').length).toBeGreaterThan(0)
    expect(screen.queryByText('Apply Configuration Changes')).toBeTruthy()

    await waitFor(() => expect(api.updateConfigs).toHaveBeenCalledTimes(1))
  })

  it('Scenario 3: skips unchanged and reverted HTTP settings, then checks and submits only the exact flow YAML edit', async () => {
    const yaml = `# Scenario 3
global: {api: {secret: admin-secret}}
drivers: []
transports:
  - name: from-gateway
    type: http
    settings:
      url: "http://localhost:9999/unused"
      webhook-addr: 0.0.0.0:9091
      webhook-secret: "\${GATEWAY_SECRET}"
      webhook-path: '/ingest' # keep this comment
      parser: { type: default }
  - {name: to-cloud, type: mqtt, settings: {broker: "tcp://broker.local:1883", qos: 1, retained: false}}
rules: [{name: forward-all, match: ALL, action: forward, targets: [to-cloud]}]
`.replaceAll('\n', '\r\n')
    const expected = yaml.replace('/ingest', '/events')
    vi.mocked(api.getConfigsRaw).mockImplementationOnce(async (onVersion) => {
      onVersion?.('"scenario3"')
      return yaml
    })
    vi.mocked(api.getTransport).mockResolvedValueOnce({
      name: 'from-gateway',
      type: 'http',
      state: 2,
      published: 0,
      failed: 0,
      received: 0,
      last_publish: '0001-01-01T00:00:00Z',
      queue_size: 0,
      dropped_commands: 0,
    })
    renderAt('/corec/inst-1/admin/transports/from-gateway')

    expect((await screen.findAllByText('from-gateway')).length).toBeGreaterThan(0)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Toggle edit configuration section' }),
    )

    const path = await screen.findByDisplayValue('/ingest')
    const preview = screen.getByRole('button', { name: 'Preview & hot-reload' })
    expect(preview).toBeDisabled()
    fireEvent.click(preview)
    fireEvent.change(path, { target: { value: '/another' } })
    expect(preview).toBeEnabled()
    fireEvent.change(path, { target: { value: '/ingest' } })
    expect(preview).toBeDisabled()
    expect(screen.getByText(/No effective configuration changes/)).toHaveAttribute('role', 'status')
    fireEvent.click(preview)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.validateConfigs).not.toHaveBeenCalled()
    expect(api.updateConfigs).not.toHaveBeenCalled()

    fireEvent.change(path, { target: { value: '/events' } })
    expect(api.validateConfigs).not.toHaveBeenCalled()
    fireEvent.click(preview)
    const confirm = await screen.findByRole('button', { name: 'Confirm & hot-reload' })
    await waitFor(() => expect(confirm).toBeEnabled())
    expect(api.validateConfigs).toHaveBeenCalledExactlyOnceWith(expected, '"scenario3"')
    expect(api.updateConfigs).not.toHaveBeenCalled()
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).not.toHaveTextContent(/GATEWAY_SECRET|admin-secret/)
    expect(dialog).toHaveTextContent('parser: { type: default }')
    expect(dialog).toHaveTextContent("webhook-path: '/events' # keep this comment")
    fireEvent.click(confirm)
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.updateConfigs).toHaveBeenCalledExactlyOnceWith({
      payload: expected,
      ifMatch: '"scenario3"',
    })
    expect(api.validateConfigs).toHaveBeenCalledTimes(1)
  })

  it('transport detail: reload goes through the same gate and cancel sends nothing', async () => {
    renderAt('/corec/inst-1/admin/transports/mqtt-out')

    expect((await screen.findAllByText('mqtt-out')).length).toBeGreaterThan(0)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Toggle edit configuration section' }))
    })
    expect(screen.getByLabelText('Broker URL')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Broker URL'), {
      target: { value: 'tcp://changed-broker.local:1883' },
    })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Preview & hot-reload' }))
    })

    expect(await screen.findByText('Apply Configuration Changes')).toBeTruthy()
    expect(screen.getByText(/pauses data collection/)).toBeTruthy()
    expect(api.updateConfigs).not.toHaveBeenCalled()

    // Cancel closes the dialog without any PUT.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    })
    await waitFor(() => expect(screen.queryByText('Apply Configuration Changes')).toBeNull())
    expect(api.updateConfigs).not.toHaveBeenCalled()
  })
})

describe('transport dropped-commands card', () => {
  it('links to the write-control ingress queue when commands were dropped', async () => {
    vi.mocked(api.getTransport).mockResolvedValueOnce({
      name: 'mqtt-out',
      type: 'mqtt',
      state: 2,
      published: 5,
      failed: 0,
      received: 0,
      last_publish: '0001-01-01T00:00:00Z',
      queue_size: 0,
      dropped_commands: 3,
    })
    renderAt('/corec/inst-2/admin/transports/mqtt-out')

    const link = await screen.findByRole('link', { name: /View dead letters/ })
    expect(link.getAttribute('href')).toBe('/corec/inst-2/admin/write?source=ingress')
    expect(screen.getByRole('link', { name: 'Transport List' }).getAttribute('href')).toBe(
      '/corec/inst-2/admin/transports',
    )
  })
})
