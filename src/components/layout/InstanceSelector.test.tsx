// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { InstanceSelector, switchInstanceTarget } from '@/components/layout/InstanceSelector'
import i18n from '@/i18n'
import { useInstanceStore } from '@/stores/instanceStore'

// Regression test: InstanceSelector must not enter a render loop when the
// instance store updates after mount. A `.map(...)` selector returns a fresh
// array every getSnapshot() under zustand v5's Object.is snapshot comparison;
// the loop only kicks in once the store is updated after mount (e.g. a
// connection probe writes lastKnownInfo), not in a plain render.
//
// Fake timers: rendering Radix Select + triggering a store-driven re-render
// schedules React scheduler macrotasks (setTimeout/setImmediate via
// performWorkUntilDeadline). Under Node 24 these can fire after the jsdom
// window is torn down → "ReferenceError: window is not defined" attributed to
// the next test file. Fake timers keep those tasks in the fake queue (cleared
// on useRealTimers) so no orphaned macrotask escapes the test.

vi.mock('@/contexts/ConnectionContext', () => ({
  useConnection: () => ({
    instance: {
      id: 'inst_a',
      name: 'Alpha',
      baseUrl: 'http://a',
      secret: 's',
      createdAt: '',
      sortOrder: 1,
    },
    isConnected: true,
    isConnecting: false,
    error: null,
    reconnect: vi.fn(),
  }),
}))

const consoleErrors: string[] = []
beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(() => {
  vi.useFakeTimers()
  consoleErrors.length = 0
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args.map(String).join(' '))
  })
  useInstanceStore.setState({ instances: [], probing: {}, probeErrors: {} })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useInstanceStore.setState({ instances: [], probing: {}, probeErrors: {} })
})

function seed() {
  useInstanceStore.setState({
    instances: [
      {
        id: 'inst_a',
        name: 'Alpha',
        baseUrl: 'http://a',
        secret: 's',
        useProxy: 'auto',
        createdAt: '',
        sortOrder: 1,
      },
      {
        id: 'inst_b',
        name: 'Bravo',
        baseUrl: 'http://b',
        secret: 's',
        useProxy: 'auto',
        createdAt: '',
        sortOrder: 2,
      },
    ],
    probing: {},
    probeErrors: {},
  })
}

describe('InstanceSelector (#185 regression)', () => {
  it('does not infinite-loop when the instance store updates after mount', () => {
    seed()
    render(
      <MemoryRouter>
        <InstanceSelector eff={false} />
      </MemoryRouter>,
    )

    // Simulate a connection probe writing lastKnownInfo + lastConnectedAt —
    // a store update after mount.
    act(() => {
      useInstanceStore.getState().setProbeResult('inst_a', true, {
        name: 'Alpha',
        version: '1.0',
        status: 'running',
        uptime: '1h',
      })
    })

    expect(screen.getByText('Alpha')).toBeTruthy()
    expect(consoleErrors.some((m) => m.includes('Maximum update depth'))).toBe(false)
  })
})

describe('switchInstanceTarget (route preservation)', () => {
  it('keeps the monitor sub-page when switching instances', () => {
    expect(switchInstanceTarget('/corec/inst-a/monitor/alerts', 'inst-b')).toBe(
      '/corec/inst-b/monitor/alerts',
    )
  })

  it('encodes a target id as one segment without carrying the previous detail', () => {
    expect(switchInstanceTarget('/corec/a/admin/drivers/plc%2F1', 'b #/2')).toBe(
      '/corec/b%20%23%2F2/admin/drivers',
    )
  })

  it('keeps the admin sub-page when switching instances', () => {
    expect(switchInstanceTarget('/corec/inst-a/admin/config', 'inst-b')).toBe(
      '/corec/inst-b/admin/config',
    )
  })

  it('drops entity-scoped detail segments to the section list page', () => {
    // The driver `drv-1` belongs to the previous instance — the new one may
    // not have it, so the switch lands on the drivers list, not a dead detail.
    expect(switchInstanceTarget('/corec/inst-a/admin/drivers/drv-1', 'inst-b')).toBe(
      '/corec/inst-b/admin/drivers',
    )
  })

  it('falls back to the section root when only the section is in the path', () => {
    expect(switchInstanceTarget('/corec/inst-a/monitor', 'inst-b')).toBe('/corec/inst-b/monitor')
  })

  it('defaults to the monitor section outside the instance tree', () => {
    expect(switchInstanceTarget('/settings', 'inst-b')).toBe('/corec/inst-b/monitor')
    expect(switchInstanceTarget('/', 'inst-b')).toBe('/corec/inst-b/monitor')
  })
})

describe('InstanceSelector dropdown dots (live status)', () => {
  /** Open the Radix Select via keyboard and return the listbox. */
  function openDropdown() {
    const { container } = render(
      <MemoryRouter initialEntries={['/corec/inst_a/monitor/dashboard']}>
        <InstanceSelector eff={false} />
      </MemoryRouter>,
    )
    const trigger = screen.getByRole('combobox', { name: 'Switch Instance — Alpha' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const listbox = screen.getByRole('listbox')
    expect(listbox).toBeTruthy()
    return { container, listbox }
  }

  it('greens an instance only when a probe actually succeeded', () => {
    seed()
    act(() => {
      // Alpha probes OK; Bravo has never been reached (no lastConnectedAt).
      useInstanceStore.getState().setProbeResult('inst_a', true, {
        name: 'Alpha',
        version: '1.0',
        status: 'running',
        uptime: '1h',
      })
    })
    openDropdown()

    const alpha = screen.getByRole('option', { name: /Alpha/ })
    expect(alpha).toHaveTextContent('Previously connected')
    expect(alpha.querySelector('.bg-status-running')).not.toBeNull()
    const bravo = screen.getByRole('option', { name: /Bravo/ })
    expect(bravo.querySelector('.bg-status-running')).toBeNull()
    expect(bravo.querySelector('.bg-status-idle')).not.toBeNull()
  })

  it('shows red for an instance the probe just reported dead — even one that connected before', () => {
    seed()
    act(() => {
      useInstanceStore.getState().setProbeResult('inst_a', true, {
        name: 'Alpha',
        version: '1.0',
      })
      useInstanceStore.getState().setProbeResult('inst_a', false, undefined, 'unreachable')
    })
    openDropdown()

    // A fresh failure verdict must override lastConnectedAt ("was ever
    // connected").
    const alpha = screen.getByRole('option', { name: /Alpha/ })
    expect(alpha).toHaveTextContent('Last check failed')
    expect(alpha.querySelector('.bg-status-error')).not.toBeNull()
    expect(alpha.querySelector('.bg-status-running')).toBeNull()
  })

  it('shows the connecting dot only for a first probe with no verdict yet', () => {
    seed()
    act(() => {
      useInstanceStore.getState().setProbing('inst_b', true)
    })
    openDropdown()

    const bravo = screen.getByRole('option', { name: /Bravo/ })
    expect(bravo.querySelector('.bg-status-warning')).not.toBeNull()
  })
})
