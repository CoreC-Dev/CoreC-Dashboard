import { AlertCircle, Cpu, ExternalLink, Plus, RefreshCw } from 'lucide-react'
import type React from 'react'
import { memo, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useParams } from 'react-router-dom'
import { useConfigRaw, useDrivers } from '@/api/hooks'
import { DependencyDelete } from '@/components/admin/DependencyDelete'
import { ConnectionSummary } from '@/components/admin/DetailPageParts'
import { InventoryCards } from '@/components/admin/InventoryCards'
import { SeedBlockedBanner } from '@/components/admin/SeedBlockedBanner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ListCardsSkeleton } from '@/components/ui/page-skeleton'
import { ConfigApplyConfirmationDialog } from '@/components/wizard/ConfigApplyConfirmationDialog'
import { EntitySearchBar, filterEntities } from '@/components/wizard/EntitySearchBar'
import { UnsavedChangesBanner } from '@/components/wizard/UnsavedChangesBanner'
import { ValidationBanner } from '@/components/wizard/ValidationBanner'
import { DriverWizard } from '@/features/admin/DriverWizard'
import { ConfigDriverCard } from '@/features/admin/driversPage/ConfigDriverCard'
import { DriverDetailDialog } from '@/features/admin/driversPage/DriverDetailDialog'
import { useApplyConfig } from '@/hooks/useApplyConfig'
import { useAutoLoadConfig } from '@/hooks/useAutoLoadConfig'
import {
  formatValidationErrors,
  formatValidationWarnings,
  useConfigValidation,
} from '@/hooks/useConfigValidation'
import { useEntityListPage } from '@/hooks/useEntityListPage'
import { useParsedConfig } from '@/hooks/useParsedConfig'
import { jsonDeepEqual } from '@/lib/configHelpers'
import { getDriverConnectionSummary } from '@/lib/connectionInfo'
import { ConnStateLabel } from '@/lib/constants'
import { instancePaths } from '@/lib/instancePaths'
import { formatNumber, isZeroTime } from '@/lib/utils'
import { useConfigStore } from '@/stores/configStore'
import type { DriverConfig } from '@/types/config'
import type { DriverStatus } from '@/types/models'

export const DriversPage: React.FC = () => {
  const { t } = useTranslation()
  const { id } = useParams<{ id: string }>()
  const { data, refetch, isFetching, isLoading, isError, error } = useDrivers()
  const [selectedDriver, setSelectedDriver] = useState<DriverStatus | null>(null)
  const { data: rawYaml } = useConfigRaw()
  const parsedConfig = useParsedConfig(rawYaml)

  const workingConfig = useConfigStore((s) => s.workingConfig)
  const savedConfig = useConfigStore((s) => s.savedConfig)
  const dirty = useConfigStore((s) => s.dirty)
  const resetToEmpty = useConfigStore((s) => s.resetToEmpty)
  const removeDriver = useConfigStore((s) => s.removeDriver)
  const findDriver = useConfigStore((s) => s.findDriver)
  const getWorkingYaml = useConfigStore((s) => s.getWorkingYaml)
  const getSavedYaml = useConfigStore((s) => s.getSavedYaml)
  const markSaved = useConfigStore((s) => s.markSaved)
  const validation = useConfigValidation()
  const validationErrors = formatValidationErrors(validation)
  const validationWarnings = formatValidationWarnings(validation)

  const [searchQuery, setSearchQuery] = useState('')

  // While the server config has never been loaded (auto-seed in
  // flight or failed, no baseline), Create must stay disabled — and the
  // block must be VISIBLE, not a silently dead button.
  const { seedBlocked } = useAutoLoadConfig()

  const { openDialog: openApplyDialog, dialogProps: applyDialogProps } = useApplyConfig({
    getWorkingYaml,
    getSavedYaml,
    markSaved,
    validationErrors,
    validationWarnings,
  })

  const {
    wizardOpen,
    setWizardOpen,
    editing: editingDriver,
    deleteTarget,
    setDeleteTarget,
    handleCreate,
    handleEdit,
    handleDelete,
    confirmDelete,
  } = useEntityListPage<DriverConfig>({
    find: findDriver,
    remove: removeDriver,
    resetToEmpty,
    hasWorkingConfig: !!workingConfig,
  })

  const drivers = data?.drivers || []

  // Config drivers (from working config, may differ from runtime)
  const configDrivers = workingConfig?.drivers ?? []
  const filteredConfigDrivers = filterEntities(configDrivers, searchQuery)

  // Precompute connection summaries once per config change instead of
  // recomputing inside every.map() iteration.
  const workingDriverConnSummaries = useMemo(() => {
    const m = new Map<string, string>()
    for (const drv of workingConfig?.drivers ?? []) {
      m.set(drv.name, getDriverConnectionSummary(workingConfig, drv.name))
    }
    return m
  }, [workingConfig])
  const parsedDriverConnSummaries = useMemo(() => {
    const m = new Map<string, string>()
    for (const drv of drivers) m.set(drv.name, getDriverConnectionSummary(parsedConfig, drv.name))
    return m
  }, [parsedConfig, drivers])

  // One page-header search bar covers BOTH zones — the runtime cards
  // filter by name/type/connection summary too, so an 80-driver site can
  // find plc-line3 without scrolling.
  const showSearch = configDrivers.length + drivers.length > 6
  const filteredRuntimeDrivers = filterEntities(
    drivers,
    searchQuery,
    (d) => parsedDriverConnSummaries.get(d.name) ?? '',
  )

  // Badges: working driver differs from the saved one (or is missing there) →
  // "pending changes"; runtime list contains the name → "live", else
  // "configured, not running". Same-name cards cross-link by anchor.
  const runtimeDriverNames = useMemo(() => new Set(drivers.map((d) => d.name)), [drivers])
  const pendingNames = useMemo(() => {
    const saved = new Map(savedConfig?.drivers?.map((row) => [row.name, row]))
    const pending = new Set(saved.keys())
    for (const driver of workingConfig?.drivers ?? []) {
      if (jsonDeepEqual(driver, saved.get(driver.name))) pending.delete(driver.name)
      else pending.add(driver.name)
    }
    return pending
  }, [workingConfig, savedConfig])
  const hasPendingDriverChanges = useCallback(
    (name: string) => pendingNames.has(name),
    [pendingNames],
  )
  const visibleNames = new Set(filteredConfigDrivers.map((row) => row.name))
  const summaryOf = useCallback(
    (name: string) => workingDriverConnSummaries.get(name) ?? '',
    [workingDriverConnSummaries],
  )
  const isRunning = useCallback(
    (name: string) => runtimeDriverNames.has(name),
    [runtimeDriverNames],
  )
  const jumpToCard = useCallback((id: string) => {
    const card = document.getElementById(id)
    card?.focus({ preventScroll: true })
    card?.scrollIntoView({ block: 'center' })
  }, [])

  const paths = instancePaths(id)
  if (!paths) return <Navigate to="/" replace />

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('drivers.title')}</h1>
          <p className="text-sm text-muted-foreground mt-1">{t('drivers.subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {showSearch && <EntitySearchBar value={searchQuery} onChange={setSearchQuery} />}
          {dirty && (
            <Button
              variant="default"
              size="sm"
              onClick={() => openApplyDialog()}
              disabled={!!validationErrors}
              className="h-8 text-xs shrink-0"
            >
              {t('drivers.applyChanges')}
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching}
            className="h-8 text-xs shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isFetching ? 'animate-spin' : ''}`} />
            <span>{t('common.refresh')}</span>
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={handleCreate}
            disabled={seedBlocked}
            className="h-8 text-xs shrink-0"
          >
            <Plus className="w-3.5 h-3.5 mr-1.5" />
            <span>{t('drivers.createDriver')}</span>
          </Button>
        </div>
      </div>

      <SeedBlockedBanner />

      <UnsavedChangesBanner
        dirty={dirty}
        unsavedChangesLabel={t('drivers.unsavedChanges')}
        applyChangesLabel={t('drivers.applyChanges')}
        hasValidationErrors={!!validationErrors}
        onApply={() => openApplyDialog()}
        onDiscard={() => useConfigStore.getState().revert()}
      />

      <DependencyDelete
        kind="drivers"
        name={deleteTarget}
        live={parsedConfig}
        onClose={() => setDeleteTarget(null)}
        onDelete={confirmDelete}
      />

      <ValidationBanner />

      {configDrivers.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
              {t('drivers.configSection')}
            </h2>
            <Badge variant="outline" className="text-xs">
              {configDrivers.length}
            </Badge>
          </div>
          {searchQuery && filteredConfigDrivers.length === 0 && (
            <p className="text-xs text-muted-foreground italic">
              {t('common.noResults', { query: searchQuery }) || `No results for "${searchQuery}"`}
            </p>
          )}
          <div className="inventory-grid grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <InventoryCards items={filteredConfigDrivers}>
              {(drv) => (
                <ConfigDriverCard
                  drv={drv}
                  onEdit={handleEdit}
                  onDelete={handleDelete}
                  summaryOf={summaryOf}
                  isRunning={isRunning}
                  onJumpToRuntime={jumpToCard}
                  hasPendingChanges={hasPendingDriverChanges}
                />
              )}
            </InventoryCards>
          </div>
        </div>
      )}

      <div className="space-y-3" key={isLoading && !drivers.length ? 'loading' : 'runtime'}>
        <div className="flex min-h-6 items-center gap-2">
          <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
            {t('drivers.runtimeSection')}
          </h2>
          {isLoading && !drivers.length ? (
            <span className="sr-only" role="status">
              {t('common.loading')}
            </span>
          ) : (
            <Badge variant="outline" className="text-xs">
              {drivers.length}
            </Badge>
          )}
        </div>
        <div className="inventory-grid grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {isLoading && drivers.length === 0 ? (
            <ListCardsSkeleton className="col-span-full" />
          ) : isError ? (
            <Card className="col-span-full p-8 text-center space-y-3">
              <AlertCircle className="mx-auto h-8 w-8 text-status-error" />
              <div className="text-sm font-semibold">{t('common.error')}</div>
              {error instanceof Error && error.message && (
                <div className="mx-auto max-w-md break-all font-mono text-xs text-status-error/80">
                  {error.message}
                </div>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => refetch()}
                disabled={isFetching}
                className="h-8 text-xs"
              >
                <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isFetching ? 'animate-spin' : ''}`} />
                {t('common.retry')}
              </Button>
            </Card>
          ) : drivers.length === 0 ? (
            <Card className="col-span-full p-8 text-center space-y-3 border-dashed">
              <p className="text-xs text-muted-foreground">{t('drivers.empty')}</p>
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCreate}
                  disabled={seedBlocked}
                  className="h-8 text-xs"
                >
                  <Plus className="w-3.5 h-3.5 mr-1.5" />
                  <span>{t('drivers.createDriver')}</span>
                </Button>
              </div>
            </Card>
          ) : filteredRuntimeDrivers.length === 0 ? (
            <Card className="col-span-full p-8 text-center text-xs text-muted-foreground border-dashed">
              {t('common.noResults', { query: searchQuery })}
            </Card>
          ) : (
            <InventoryCards items={filteredRuntimeDrivers}>
              {(drv) => (
                <RuntimeDriverCard
                  drv={drv}
                  summary={parsedDriverConnSummaries.get(drv.name) ?? ''}
                  pending={pendingNames.has(drv.name)}
                  configVisible={visibleNames.has(drv.name)}
                  href={paths.driver(drv.name)}
                  jumpToCard={jumpToCard}
                  onSelect={setSelectedDriver}
                />
              )}
            </InventoryCards>
          )}
        </div>
      </div>

      {selectedDriver && (
        <DriverDetailDialog driver={selectedDriver} onClose={() => setSelectedDriver(null)} />
      )}

      <DriverWizard open={wizardOpen} onOpenChange={setWizardOpen} existingDriver={editingDriver} />
      <ConfigApplyConfirmationDialog {...applyDialogProps} />
    </div>
  )
}

interface RuntimeDriverCardProps {
  drv: DriverStatus
  summary: string
  pending: boolean
  configVisible: boolean
  href: string
  jumpToCard: (id: string) => void
  onSelect: (driver: DriverStatus) => void
}

const RuntimeDriverCard = memo(function RuntimeDriverCard({
  drv,
  summary,
  pending,
  configVisible,
  href,
  jumpToCard,
  onSelect,
}: RuntimeDriverCardProps) {
  const { t } = useTranslation()
  const st = ConnStateLabel[drv.state] || ConnStateLabel[0]
  return (
    <Card
      id={`runtime-driver-${drv.name}`}
      tabIndex={-1}
      role="group"
      aria-label={`${drv.name} — ${t(st.key)}`}
      className="inventory-runtime relative min-w-0 border-border bg-card hover:border-primary/40 transition-colors group scroll-mt-24"
    >
      <CardHeader className="p-4 pb-2">
        <div className="flex items-start justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary group-hover:bg-primary/15 transition-colors">
              <Cpu className="w-4 h-4" />
            </div>
            <div>
              <CardTitle className="text-sm font-semibold">{drv.name}</CardTitle>
              <CardDescription className="text-xs font-mono">{drv.type}</CardDescription>
              <ConnectionSummary summary={summary} />
              {pending && configVisible ? (
                <button
                  type="button"
                  onClick={() => jumpToCard(`cfg-driver-${drv.name}`)}
                  title={t('drivers.jumpToConfig')}
                  aria-label={`${t('drivers.zonePendingChanges')} · ${t('drivers.jumpToConfig')} — ${drv.name}`}
                  className="relative z-10 min-h-6 mt-1.5 inline-flex items-center rounded-full border border-status-warning/30 bg-status-warning/10 px-2 py-0.5 text-xs text-status-warning hover:bg-status-warning/20 transition-colors"
                >
                  {t('drivers.zonePendingChanges')}
                </button>
              ) : (
                pending && (
                  <span className="text-xs text-status-warning">
                    {t('drivers.zonePendingChanges')}
                  </span>
                )
              )}
            </div>
          </div>
          <Badge variant="outline" className={`text-xs ${st.badgeColor}`}>
            <span className={`w-1.5 h-1.5 rounded-full mr-1.5 ${st.dotColor}`} />
            {t(st.key)}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="p-4 pt-2 space-y-3">
        <div className="grid grid-cols-3 gap-2 text-center p-2 rounded-lg bg-muted/40 border border-border text-xs">
          <div>
            <div className="text-muted-foreground text-xs">{t('drivers.tags')}</div>
            <div className="font-mono font-bold">{drv.tag_count}</div>
          </div>
          <div>
            <div className="text-muted-foreground text-xs">{t('drivers.reads')}</div>
            <div className="font-mono font-bold text-status-running">
              {formatNumber(drv.read_count)}
            </div>
          </div>
          <div>
            <div className="text-muted-foreground text-xs">{t('drivers.errors')}</div>
            <div className="font-mono font-bold text-status-error">{drv.error_count}</div>
          </div>
        </div>

        <div className="text-xs space-y-1 text-muted-foreground">
          <div className="flex items-center justify-between">
            <span>{t('drivers.reconnectFailures')}</span>
            <span className="font-mono font-medium text-foreground">{drv.reconnect_count}</span>
          </div>
          <div className="flex items-center justify-between">
            <span>{t('drivers.lastRead')}</span>
            <span className="font-mono text-foreground truncate max-w-[140px]">
              {isZeroTime(drv.last_read)
                ? t('drivers.never')
                : new Date(drv.last_read).toLocaleTimeString()}
            </span>
          </div>
        </div>

        {drv.last_error && (
          <div className="p-2 rounded bg-status-error/10 border border-status-error/20 text-status-error text-xs truncate flex items-center space-x-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{drv.last_error}</span>
          </div>
        )}

        <div className="pt-1 flex items-center justify-between text-xs">
          <button
            type="button"
            onClick={() => onSelect(drv)}
            aria-label={`${t('drivers.viewTags')} — ${drv.name}`}
            className="relative z-10 min-h-8 text-muted-foreground hover:text-primary hover:underline"
          >
            {t('drivers.viewTags')}
          </button>
          <Link
            to={href}
            aria-label={`${t('drivers.viewDetails')} — ${drv.name}`}
            className="flex min-h-8 items-center text-primary group-hover:underline after:absolute after:inset-0 after:rounded-3xl"
          >
            <span>{t('drivers.viewDetails')}</span>
            <ExternalLink className="w-3 h-3 ml-1" />
          </Link>
        </div>
      </CardContent>
    </Card>
  )
})
