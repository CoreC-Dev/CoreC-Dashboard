// @vitest-environment jsdom
// Regression: the transport delete scan must warn about rules that
// reference the transport as a target — including rules that exist only in
// the working config (created, not yet applied).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TransportsPage } from '@/features/admin/TransportsPage'
import i18n from '@/i18n'
import { useConfigStore } from '@/stores/configStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { InstanceRoute } from '@/test/InstanceRoute'
import type { CoreCConfig } from '@/types/config'

vi.setConfig({ testTimeout: 15_000 })

vi.mock('@/api/endpoints', () => ({
  getRules: vi.fn().mockResolvedValue({ rules: [] }),
  getTransports: vi.fn().mockResolvedValue({ transports: [] }),
  // Saved config: the transport exists, but NOT the pending rule — the
  // rule below lives only in the working config.
  getConfigsRaw: vi
    .fn()
    .mockResolvedValue(
      [
        'transports:',
        '  - name: mqtt-out',
        '    type: mqtt',
        '    settings:',
        '      broker: tcp://broker:1883',
        '',
      ].join('\n'),
    ),
  updateConfigs: vi.fn().mockResolvedValue(undefined),
}))

const MQTT_OUT = { name: 'mqtt-out', type: 'mqtt', settings: { broker: 'tcp://broker:1883' } }

const SAVED: CoreCConfig = { transports: [MQTT_OUT] }
const WORKING: CoreCConfig = {
  transports: [MQTT_OUT],
  rules: [
    // Pending rule: created in the working config, not yet applied — the
    // delete scan must warn about it too (working ∪ saved).
    { name: 'pending-fwd', match: 'ALL', action: 'forward', priority: 100, target: 'mqtt-out' },
  ],
}

function wrap(el: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false, staleTime: Infinity } },
  })
  return (
    <QueryClientProvider client={qc}>
      <InstanceRoute page="admin/transports">{el}</InstanceRoute>
    </QueryClientProvider>
  )
}

beforeAll(async () => {
  useConnectionStore.getState().setConnected(true)
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  useConfigStore.setState({
    workingConfig: WORKING,
    savedConfig: SAVED,
    dirty: true,
    seedStatus: 'ready',
    seedError: null,
  })
})

afterEach(() => {
  cleanup()
  useConfigStore.getState().reset()
})

describe('TransportsPage delete confirmation — dependent rules', () => {
  it('lists pending working-config rules that reference the transport', async () => {
    render(wrap(<TransportsPage />))

    // The config-section card for mqtt-out is rendered; open its delete dialog.
    await screen.findByText('mqtt-out')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    })

    // The pending (unapplied) rule is listed with the audit copy.
    expect(await screen.findByText('1 path(s) reference this transport:')).toBeTruthy()
    expect(screen.getByText('pending-fwd → forward')).toBeTruthy()
    expect(screen.getByText(/dangling target after deletion/)).toBeTruthy()

    // Confirming removes the transport from the working config (still
    // delayed-apply: no PUT happens here).
    const { updateConfigs } = await import('@/api/endpoints')
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!)
    })
    expect(useConfigStore.getState().workingConfig?.transports).toHaveLength(0)
    expect(vi.mocked(updateConfigs)).not.toHaveBeenCalled()
  })

  it('rewrites fallback and direct references together, then undoes only that deletion', async () => {
    const draft = {
      ...WORKING,
      transports: [
        MQTT_OUT,
        { ...MQTT_OUT, name: 'primary', fallback: 'mqtt-out' },
        { ...MQTT_OUT, name: 'new' },
      ],
      rules: [
        ...WORKING.rules!,
        { name: 'indirect', match: 'ALL', action: 'forward', target: 'primary' },
        { name: 'fan', match: 'ALL', action: 'mirror', targets: ['mqtt-out', 'new'] },
      ],
    }
    useConfigStore.setState({ workingConfig: draft, workingETag: 'draft-42' })
    render(wrap(<TransportsPage />))
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0])
    expect(await screen.findByText('primary → fallback')).toBeTruthy()
    expect(screen.getByText('indirect → forward')).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'primary' })).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: /Replacement transport/ }), {
      target: { value: 'new' },
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!)
    const after = useConfigStore.getState()
    expect(after.workingConfig?.transports?.[0].fallback).toBe('new')
    expect(after.workingConfig?.rules?.[0].target).toBe('new')
    expect(after.workingConfig?.rules?.[2].targets).toEqual(['new'])
    expect(after.workingETag).toBe('draft-42')
    expect(after.savedConfig).toBe(SAVED)
    fireEvent.click(screen.getByRole('button', { name: 'Undo deletion' }))
    expect(useConfigStore.getState().workingConfig).toEqual(draft)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('does not undo over a later edit', async () => {
    render(wrap(<TransportsPage />))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!)
    expect(await screen.findByRole('button', { name: 'Undo deletion' })).toBeTruthy()
    act(() => useConfigStore.getState().removeRule('pending-fwd'))
    expect(screen.queryByRole('button', { name: 'Undo deletion' })).toBeNull()
  })

  it('shows the plain confirmation when nothing references the transport', async () => {
    useConfigStore.setState({
      workingConfig: { transports: [MQTT_OUT] },
      savedConfig: { transports: [MQTT_OUT] },
      dirty: false,
    })
    render(wrap(<TransportsPage />))

    await screen.findByText('mqtt-out')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    })

    expect(
      await screen.findByText(/Are you sure you want to delete transport "mqtt-out"/),
    ).toBeTruthy()
    expect(screen.queryByText(/reference this transport/)).toBeNull()
  })
})
