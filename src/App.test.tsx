// @vitest-environment jsdom
// The AI assistant is mounted by the App layer inside ConnectionGate on
// both instance route trees (monitor/admin), exactly once per route; the
// homepage has no assistant entry point.
import { cleanup, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '@/App'
import i18n from '@/i18n'
import { useInstanceStore } from '@/stores/instanceStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no matchMedia; theme/sidebar hooks probe it in module scope.
vi.hoisted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'undefined') {
    const stub = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })
    Object.defineProperty(window, 'matchMedia', {
      value: stub,
      writable: true,
      configurable: true,
    })
  }
})

// The shell chrome (nav, alert stream, palette) is covered by its own
// tests; here only the mount wiring matters.
vi.mock('@/components/layout/AppShell', () => ({
  AppShell: ({ assistant }: { assistant: React.ReactNode }) => (
    <div data-testid="app-shell">{assistant}</div>
  ),
}))

// Skip the connection probe: the gate renders its children directly.
vi.mock('@/contexts/ConnectionContext', () => ({
  ConnectionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useConnection: () => ({
    instance: useInstanceStore.getState().instances[0],
    isConnected: true,
    isConnecting: false,
    error: null,
    reconnect: vi.fn(),
  }),
}))

// Page chunks are lazy; the route content is irrelevant to the mount test.
vi.mock('@/features/home/InstancePanel', () => ({ InstancePanel: () => null }))
vi.mock('@/features/monitor/DashboardPage', () => ({ DashboardPage: () => null }))
vi.mock('@/features/admin/DriversPage', () => ({ DriversPage: () => null }))

const RealRO = globalThis.ResizeObserver

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  class MockRO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = MockRO as unknown as typeof ResizeObserver
  useInstanceStore.setState({
    instances: [
      {
        id: 'inst_a',
        name: 'Alpha',
        baseUrl: 'http://a',
        secret: '',
        createdAt: '',
        sortOrder: 1,
      },
    ],
  })
})

afterEach(() => {
  cleanup()
  globalThis.ResizeObserver = RealRO
  useInstanceStore.setState({ instances: [] })
})

async function renderAt(hash: string) {
  window.location.hash = hash
  // Flush the lazy route chunks inside act so no suspended load leaks out.
  await act(async () => {
    render(<App />)
  })
}

describe('App route identity', () => {
  it('distinguishes detail, site and language without query parameters', async () => {
    await renderAt('#/corec/inst_a/admin/drivers/PLC%20A?filter=private')
    expect(document.title).toBe('Southbound Drivers · PLC A — Alpha — CoreC Dashboard')
    await act(async () => {
      await i18n.changeLanguage('zh-CN')
    })
    expect(document.title).toBe('南向驱动 · PLC A — Alpha — CoreC Dashboard')
    expect(document.documentElement.lang).toBe('zh-CN')
    await act(async () => {
      await i18n.changeLanguage('en')
    })
    expect(document.documentElement.lang).toBe('en')
  })

  it('does not connect or silently redirect a missing instance', async () => {
    await renderAt('#/corec/missing/admin/write?tag=private')
    expect(screen.queryByTestId('app-shell')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Instance not found' })).toBeVisible()
    expect(screen.getByRole('link', { name: /Alpha/ })).toHaveAttribute(
      'href',
      '#/corec/inst_a/monitor/dashboard',
    )
    expect(window.location.hash).toBe('#/corec/missing/admin/write?tag=private')
    expect(document.title).toBe('Instance not found — CoreC Dashboard')
  })

  it('explains an unknown page and offers an exit even without saved sites', async () => {
    useInstanceStore.setState({ instances: [] })
    await renderAt('#/retired')
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Back to instances' })).toHaveAttribute('href', '#/')
  })
})

describe('App assistant mount', () => {
  it('mounts exactly one assistant entry on the monitor route', async () => {
    await renderAt('#/corec/inst_a/monitor/dashboard')

    expect(screen.getByTestId('app-shell')).toBeTruthy()
    expect(screen.getAllByLabelText(i18n.t('assistant.open'))).toHaveLength(1)
  })

  it('mounts exactly one assistant entry on the admin route', async () => {
    await renderAt('#/corec/inst_a/admin/drivers')

    expect(screen.getByTestId('app-shell')).toBeTruthy()
    expect(screen.getAllByLabelText(i18n.t('assistant.open'))).toHaveLength(1)
  })

  it('has no assistant entry on the homepage', async () => {
    await renderAt('#/')

    expect(screen.queryByLabelText(i18n.t('assistant.open'))).toBeNull()
  })
})
