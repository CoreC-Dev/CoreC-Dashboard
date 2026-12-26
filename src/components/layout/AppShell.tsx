import { Menu } from 'lucide-react'
import type React from 'react'
import { lazy, Suspense, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { AlertStreamProvider } from '@/components/layout/AlertStreamProvider'
import { CommandPalette } from '@/components/layout/CommandPalette'
import { siteHost, usePageLabel } from '@/components/layout/RouteIdentity'
import { SidebarNav } from '@/components/layout/SidebarNav'
import { streamBadgeTone } from '@/components/layout/StreamStatusBadge'
import { StreamStatusBanner } from '@/components/layout/StreamStatusBanner'
import { useSidebarState } from '@/components/layout/useSidebarState'
import { DialogScope } from '@/components/ui/dialog-scope'
import { Sheet, SheetClose, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { useConnection } from '@/contexts/ConnectionContext'
import { cn } from '@/lib/cn'
import { deriveAggregate, useWsStatusStore } from '@/stores/wsStatusStore'

// Monitor routes don't need the YAML parser or a /configs/raw request.
const AdminConfigSeed = lazy(() =>
  import('@/components/layout/AdminConfigSeed').then((m) => ({ default: m.AdminConfigSeed })),
)

export const AppShell: React.FC<{ assistant?: React.ReactNode }> = ({ assistant }) => {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const { instance } = useConnection()
  const page = usePageLabel()
  const host = instance ? siteHost(instance.baseUrl) : ''
  const site = instance ? [instance.name, host].filter(Boolean).join(' · ') : ''
  const aggregate = useWsStatusStore((s) => deriveAggregate(s.streams))
  const tone = streamBadgeTone(aggregate)
  const { isMobile, collapsed, setCollapsed, mobileOpen, setMobileOpen } = useSidebarState()
  const main = useRef<HTMLElement>(null)
  const menu = useRef<HTMLButtonElement>(null)
  const previousPath = useRef(pathname)
  const drawerPath = useRef(pathname)

  useLayoutEffect(() => {
    if (previousPath.current !== pathname) {
      previousPath.current = pathname
      main.current?.focus({ preventScroll: true })
    }
  }, [pathname])

  return (
    <DialogScope.Provider value={site ? `${t('shell.site', { site })} · ${page}` : ''}>
      <div className="h-dvh w-full bg-background text-foreground overflow-hidden relative">
        <button
          type="button"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-1/2 focus:-translate-x-1/2 focus:z-40 focus:rounded-lg focus:bg-card focus:p-3"
          onClick={() => main.current?.focus()}
        >
          {t('shell.skip')}
        </button>
        <AlertStreamProvider />
        {pathname.includes('/admin/') && (
          <Suspense fallback={null}>
            <AdminConfigSeed />
          </Suspense>
        )}
        <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
          <div
            className="absolute -top-40 -right-40 w-[600px] h-[600px] rounded-full opacity-[0.03]"
            style={{
              background: 'radial-gradient(circle, hsl(var(--primary)) 0%, transparent 70%)',
            }}
          />
        </div>

        {isMobile && (
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent
              side="left"
              aria-describedby={undefined}
              className="py-4 px-3 max-w-full"
              style={{ boxShadow: 'var(--shadow-panel)' }}
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                const target = pathname === drawerPath.current ? menu : main
                target.current?.focus()
              }}
            >
              <SheetTitle>{t('aria.navigation')}</SheetTitle>
              <SheetClose className="pressable self-end rounded-lg px-3 py-2 text-sm hover:bg-muted">
                {t('common.close')}
              </SheetClose>
              <div className="flex flex-col gap-3 overflow-y-auto flex-1 min-h-0">
                <SidebarNav collapsed={collapsed} setCollapsed={setCollapsed} isMobile />
              </div>
            </SheetContent>
          </Sheet>
        )}

        <div
          className="h-full mx-auto flex gap-4 md:p-4"
          style={{ maxWidth: `calc(${collapsed ? 80 : 220}px + 1448px)` }}
        >
          {!isMobile && (
            <aside
              className={cn(
                'shrink-0 flex flex-col py-2 gap-2 overflow-y-auto',
                collapsed ? 'w-[80px] px-2 items-center' : 'w-[220px] px-3',
              )}
            >
              <SidebarNav collapsed={collapsed} setCollapsed={setCollapsed} isMobile={false} />
            </aside>
          )}
          <div className="flex-1 flex flex-col min-w-0 overflow-hidden h-full">
            <header className="flex items-center-safe px-2 pt-2 md:pt-0 shrink-0 gap-2 max-h-[28dvh] overflow-y-auto">
              {isMobile && (
                <>
                  <button
                    ref={menu}
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={mobileOpen}
                    aria-label={t('aria.openMenu')}
                    onClick={() => {
                      drawerPath.current = pathname
                      setMobileOpen(true)
                    }}
                    className="press-icon grid place-items-center size-11 rounded-xl bg-card border border-border shrink-0"
                  >
                    <Menu className="size-5" />
                  </button>
                  <Link
                    to="/"
                    className="hidden min-[380px]:block shrink-0"
                    aria-label={t('aria.corecHome')}
                  >
                    <img src="/logo.svg" alt="CoreC" className="size-8" />
                  </Link>
                </>
              )}
              <div className="flex-1 min-w-0 text-sm [overflow-wrap:anywhere]">
                <div className="font-semibold">
                  <bdi>{instance?.name}</bdi>{' '}
                  <span className="text-xs font-normal text-muted-foreground">{host}</span>
                </div>
                <div key={page} className="value-received">
                  {page}
                </div>
              </div>
              {!isMobile && (
                <span className="text-xs text-muted-foreground" aria-hidden>
                  {t(tone.labelKey)}
                </span>
              )}
              {assistant}
            </header>
            {isMobile && (
              <div
                role="status"
                className="flex items-center gap-2 px-3 pt-1 text-xs text-muted-foreground"
              >
                <span
                  aria-hidden
                  className={cn('size-2.5 rounded-full shrink-0 transition-colors', tone.dot)}
                />
                {t(tone.labelKey)}
              </div>
            )}
            <main className="flex-1 min-h-0 flex flex-col">
              <div className="w-full p-2 md:py-3 md:px-0 flex-1 flex flex-col min-h-0">
                <div className="shrink-0 max-h-[30dvh] overflow-y-auto">
                  <StreamStatusBanner />
                </div>
                <div
                  className="bg-card rounded-3xl squircle p-3 sm:p-5 lg:px-10 lg:py-9 flex-1 min-h-0 flex flex-col overflow-hidden border border-border/40"
                  style={{ boxShadow: 'var(--shadow-card)' }}
                >
                  <section
                    key={pathname}
                    ref={main}
                    aria-label={page}
                    tabIndex={-1}
                    className="page-enter flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable]"
                  >
                    <Outlet />
                  </section>
                </div>
              </div>
            </main>
          </div>
        </div>
        <CommandPalette />
      </div>
    </DialogScope.Provider>
  )
}
