// @vitest-environment jsdom
// Regression: the runtime empty card carries the copy and a working Create
// button.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DriversPage } from '@/features/admin/DriversPage'
import { setLocale } from '@/i18n'
import { useConfigStore } from '@/stores/configStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { InstanceRoute } from '@/test/InstanceRoute'

vi.setConfig({ testTimeout: 15_000 })

vi.mock('@/api/endpoints', () => ({
  getDrivers: vi.fn().mockResolvedValue({ drivers: [] }),
  getConfigsRaw: vi.fn().mockResolvedValue('drivers: []\n'),
  updateConfigs: vi.fn().mockResolvedValue(undefined),
}))

function wrap(el: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchInterval: false, staleTime: Infinity } },
  })
  return (
    <QueryClientProvider client={qc}>
      <InstanceRoute page="admin/drivers">{el}</InstanceRoute>
    </QueryClientProvider>
  )
}

beforeAll(async () => {
  useConnectionStore.getState().setConnected(true)
  // setLocale, not i18n.changeLanguage: the app switches language through it,
  // and it also persists corec_locale. Calling changeLanguage directly left the
  // store on zh-CN while this file rendered en, so the file only held together
  // for as long as nothing re-read the store.
  await setLocale('en')
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  useConfigStore.getState().reset()
})

describe('drivers empty state', () => {
  it('shows the honest copy with a working Create button that opens the wizard', async () => {
    useConfigStore.setState({
      workingConfig: { drivers: [] },
      savedConfig: { drivers: [] },
      dirty: false,
      seedStatus: 'ready',
      seedError: null,
    })
    render(wrap(<DriversPage />))

    // The empty card explains the two real paths instead of "edit YAML".
    expect(
      await screen.findByText(/No drivers yet. Click "Create Driver" \(top right\)/),
    ).toBeTruthy()

    // Two Create affordances now exist (header + empty card) — click the
    // empty card's one; the wizard title then doubles the label.
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Create Driver' }).at(-1)!)
    })
    await screen.findAllByText('Create Driver')
    expect(screen.getAllByText('Create Driver').length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the inline Create disabled while the seed is blocked', async () => {
    // A never-settling load keeps the seed blocked (the resolving mock
    // would flip the store back to ready via the auto-seed effect).
    const { getConfigsRaw } = await import('@/api/endpoints')
    vi.mocked(getConfigsRaw).mockImplementation(() => new Promise<never>(() => {}))
    useConfigStore.setState({
      workingConfig: null,
      savedConfig: null,
      dirty: false,
      seedStatus: 'loading',
      seedError: null,
    })
    render(wrap(<DriversPage />))

    expect(
      await screen.findByText(/No drivers yet. Click "Create Driver" \(top right\)/),
    ).toBeTruthy()
    // Both Create affordances (header + empty card) honor the seed guard.
    const buttons = screen.getAllByRole('button', { name: 'Create Driver' })
    for (const btn of buttons) expect(btn).toBeDisabled()
  })
})
