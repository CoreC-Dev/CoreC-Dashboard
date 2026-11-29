import type React from 'react'
import { lazy, Suspense } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { AppShell } from '@/components/layout/AppShell'
import { ConnectionGate } from '@/components/layout/ConnectionGate'
import { Toaster } from '@/components/layout/Toaster'
import { Skeleton } from '@/components/ui/skeleton'
import { AiTaskProvider } from '@/contexts/AiTaskContext'
import { ConnectionProvider } from '@/contexts/ConnectionContext'
import { AssistantPanel } from '@/features/assistant/AssistantPanel'
import { answerAiTaskFollowUp, runAiTask } from '@/features/assistant/tasks/runner'
import i18n from '@/i18n'
import { registerRouteLoaders } from '@/lib/routePrefetch'
import { useInstanceStore } from '@/stores/instanceStore'

// Route-level code splitting: each page is a separate chunk, loaded on
// demand via React.lazy + Suspense.
const InstancePanel = lazy(() =>
  import('@/features/home/InstancePanel').then((m) => ({ default: m.InstancePanel })),
)
const GlobalSettingsPage = lazy(() =>
  import('@/features/settings/GlobalSettingsPage').then((m) => ({ default: m.GlobalSettingsPage })),
)
const DashboardPage = lazy(() =>
  import('@/features/monitor/DashboardPage').then((m) => ({ default: m.DashboardPage })),
)
const TagExplorerPage = lazy(() =>
  import('@/features/monitor/TagExplorerPage').then((m) => ({ default: m.TagExplorerPage })),
)
const AlertsPage = lazy(() =>
  import('@/features/monitor/AlertsPage').then((m) => ({ default: m.AlertsPage })),
)
const DriversPage = lazy(() =>
  import('@/features/admin/DriversPage').then((m) => ({ default: m.DriversPage })),
)
const DriverDetailPage = lazy(() =>
  import('@/features/admin/DriverDetailPage').then((m) => ({ default: m.DriverDetailPage })),
)
const TransportsPage = lazy(() =>
  import('@/features/admin/TransportsPage').then((m) => ({ default: m.TransportsPage })),
)
const TransportDetailPage = lazy(() =>
  import('@/features/admin/TransportDetailPage').then((m) => ({ default: m.TransportDetailPage })),
)
const RulesPage = lazy(() =>
  import('@/features/admin/RulesPage').then((m) => ({ default: m.RulesPage })),
)
const WriteControlPage = lazy(() =>
  import('@/features/admin/WriteControlPage').then((m) => ({ default: m.WriteControlPage })),
)
const ConfigCenterPage = lazy(() =>
  import('@/features/admin/ConfigCenterPage').then((m) => ({ default: m.ConfigCenterPage })),
)
const TopologyPage = lazy(() =>
  import('@/features/admin/TopologyPage').then((m) => ({ default: m.TopologyPage })),
)
const DiagnosticsPage = lazy(() =>
  import('@/features/admin/DiagnosticsPage').then((m) => ({ default: m.DiagnosticsPage })),
)

// Nav-hover warming loads the same lazy chunks as the routes below.
registerRouteLoaders({
  '/monitor/dashboard': () => import('@/features/monitor/DashboardPage'),
  '/monitor/tags': () => import('@/features/monitor/TagExplorerPage'),
  '/monitor/alerts': () => import('@/features/monitor/AlertsPage'),
  '/admin/drivers': () => import('@/features/admin/DriversPage'),
  '/admin/transports': () => import('@/features/admin/TransportsPage'),
  '/admin/rules': () => import('@/features/admin/RulesPage'),
  '/admin/write': () => import('@/features/admin/WriteControlPage'),
  '/admin/config': () => import('@/features/admin/ConfigCenterPage'),
  '/admin/topology': () => import('@/features/admin/TopologyPage'),
  '/admin/diagnostics': () => import('@/features/admin/DiagnosticsPage'),
})

// Minimal Suspense fallback while a lazy chunk loads.
const LoadingFallback: React.FC = () => (
  <div
    className="flex flex-col items-center justify-center h-full min-h-[50vh] gap-2"
    role="status"
    aria-label={i18n.t('common.loading', { defaultValue: 'Loading…' })}
  >
    <Skeleton className="h-4 w-40" />
    <Skeleton className="h-3 w-28" />
  </div>
)

// Per-route error boundary. Keyed on pathname so navigating to a different
// route resets the boundary state.
const RouteErrorBoundary: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation()
  return (
    <ErrorBoundary key={pathname}>
      <Suspense fallback={<LoadingFallback />}>{children}</Suspense>
    </ErrorBoundary>
  )
}

/**
 * InstanceGuard — wraps the instance route tree. Checks that the instance ID
 * from the route exists in the store. If not, redirects to home. If yes,
 * wraps children in ConnectionProvider (which sets the active connection and
 * provides a per-instance QueryClient).
 */
const InstanceGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { id } = useParams<{ id: string }>()
  const instance = useInstanceStore((s) => s.instances.find((i) => i.id === id))

  if (!id || !instance) {
    return <Navigate to="/" replace />
  }

  return <ConnectionProvider instanceId={id}>{children}</ConnectionProvider>
}

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <HashRouter>
        <AiTaskProvider runner={runAiTask} followUp={answerAiTaskFollowUp}>
          <Routes>
            {/* Homepage — instance management panel */}
            <Route
              path="/"
              element={
                <RouteErrorBoundary>
                  <InstancePanel />
                </RouteErrorBoundary>
              }
            />

            {/* Global settings */}
            <Route
              path="/settings"
              element={
                <RouteErrorBoundary>
                  <GlobalSettingsPage />
                </RouteErrorBoundary>
              }
            />

            {/* Instance-scoped Monitor space */}
            <Route
              path="/corec/:id/monitor"
              element={
                <InstanceGuard>
                  <ConnectionGate>
                    <AppShell />
                    <AssistantPanel />
                  </ConnectionGate>
                </InstanceGuard>
              }
            >
              <Route index element={<Navigate to="dashboard" replace />} />
              <Route
                path="dashboard"
                element={
                  <RouteErrorBoundary>
                    <DashboardPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="tags"
                element={
                  <RouteErrorBoundary>
                    <TagExplorerPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="alerts"
                element={
                  <RouteErrorBoundary>
                    <AlertsPage />
                  </RouteErrorBoundary>
                }
              />
            </Route>

            {/* Instance-scoped Admin space */}
            <Route
              path="/corec/:id/admin"
              element={
                <InstanceGuard>
                  <ConnectionGate>
                    <AppShell />
                    <AssistantPanel />
                  </ConnectionGate>
                </InstanceGuard>
              }
            >
              <Route index element={<Navigate to="drivers" replace />} />
              <Route
                path="drivers"
                element={
                  <RouteErrorBoundary>
                    <DriversPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="drivers/:name"
                element={
                  <RouteErrorBoundary>
                    <DriverDetailPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="transports"
                element={
                  <RouteErrorBoundary>
                    <TransportsPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="transports/:name"
                element={
                  <RouteErrorBoundary>
                    <TransportDetailPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="rules"
                element={
                  <RouteErrorBoundary>
                    <RulesPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="write"
                element={
                  <RouteErrorBoundary>
                    <WriteControlPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="config"
                element={
                  <RouteErrorBoundary>
                    <ConfigCenterPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="topology"
                element={
                  <RouteErrorBoundary>
                    <TopologyPage />
                  </RouteErrorBoundary>
                }
              />
              <Route
                path="diagnostics"
                element={
                  <RouteErrorBoundary>
                    <DiagnosticsPage />
                  </RouteErrorBoundary>
                }
              />
            </Route>

            {/* Fallback */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AiTaskProvider>
      </HashRouter>
      <Toaster />
    </ErrorBoundary>
  )
}

export default App
