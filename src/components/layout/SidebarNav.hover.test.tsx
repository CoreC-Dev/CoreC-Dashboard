// @vitest-environment jsdom
// The rail clips horizontal overflow; hover feedback must stay inside each link.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarNav } from '@/components/layout/SidebarNav'
import i18n from '@/i18n'
import { useAlertStore } from '@/stores/alertStore'
import { useInstanceStore } from '@/stores/instanceStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// SidebarNav pulls in ThemeSelector → themeStore, whose module scope probes
// prefers-color-scheme via window.matchMedia — absent in jsdom. Hoisted so
// it runs before the imports evaluate.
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

const RealRO = globalThis.ResizeObserver

beforeEach(() => {
  cleanup()
  vi.useFakeTimers()
  class MockRO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = MockRO as unknown as typeof ResizeObserver
  useAlertStore.setState({ unreadErrorCount: 0, deadLetterCount: 0 })
  useInstanceStore.setState({ instances: [], probing: {}, probeErrors: {} })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  globalThis.ResizeObserver = RealRO
  useInstanceStore.setState({ instances: [], probing: {}, probeErrors: {} })
})

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

function renderNav(collapsed: boolean, page = 'monitor/dashboard') {
  return render(
    <MemoryRouter initialEntries={[`/corec/inst_a/${page}`]}>
      <Routes>
        <Route
          path="/corec/:id/*"
          element={<SidebarNav collapsed={collapsed} setCollapsed={() => {}} isMobile={false} />}
        />
      </Routes>
    </MemoryRouter>,
  )
}

const SLOW_RENDER = { timeout: 20000 }

describe('SidebarNav hover motion contract', () => {
  it.each([true, false])(
    'keeps links and icons centered within the clip edge, with a static logo (collapsed: %s)',
    SLOW_RENDER,
    (collapsed) => {
      const { container } = renderNav(collapsed)
      const links = container.querySelectorAll('nav a')
      expect(links.length).toBeGreaterThan(0)
      for (const link of links) {
        expect(link).toHaveClass(collapsed ? 'rounded-full' : 'rounded-lg', 'transition-colors')
        expect(link.className).not.toMatch(/translate|scale-|transition-all|duration-/)
        const icon = link.querySelector('svg')
        expect(icon).toBeInTheDocument()
        expect(icon?.getAttribute('class')).not.toMatch(/translate|scale-|transition-|duration-/)
      }
      const logo = screen.getByRole('img', { name: 'CoreC' })
      expect(logo).toHaveAttribute('src', '/logo.svg')
      expect(logo.className).not.toMatch(/transition|duration-|animate-/)
      const toggle = screen.getByRole('button', {
        name: collapsed ? 'Expand sidebar' : 'Collapse sidebar',
      })
      expect(toggle).toHaveClass('press-icon')
      expect(toggle.className).not.toMatch(/scale-|transition-all|duration-/)
      const back = screen.getByRole('button', { name: 'Back to instances' })
      expect(back.classList.contains('press-icon')).toBe(collapsed)
    },
  )

  it('glides from a detail route’s parent link to the next route', SLOW_RENDER, () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      return new DOMRect(0, this.pathname.endsWith('/drivers') ? 126 : 42, 36, 36)
    })
    const { container } = renderNav(true, 'admin/drivers/plc1')
    const drivers = screen.getByRole('link', { name: 'Southbound Drivers' })
    expect(drivers).toHaveAttribute('aria-current', 'page')
    const highlight = container.querySelector('div[aria-hidden][style*="transform"]')
    expect(highlight).toHaveStyle({ transform: 'translate(0px, 126px)' })
    expect(highlight).not.toHaveClass('selection-glide')
    const tags = screen.getByRole('link', { name: 'Live Tags' })
    fireEvent.click(tags)
    expect(tags).toHaveAttribute('aria-current', 'page')
    expect(container.querySelectorAll('.selection-glide')).toHaveLength(1)
    expect(highlight).toHaveClass('selection-glide')
    expect(highlight).toHaveStyle({ transform: 'translate(0px, 42px)' })
  })
})
