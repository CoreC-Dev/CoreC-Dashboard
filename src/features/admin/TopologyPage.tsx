import { AlertCircle, ArrowRight, Cpu, GitBranch, Radio, Send } from 'lucide-react'
import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useParams } from 'react-router-dom'
import {
  useConfigRaw,
  useConfigs,
  useDrivers,
  useRules,
  useServerInfo,
  useStats,
  useTransports,
} from '@/api/hooks'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { InlinePanelSkeleton } from '@/components/ui/page-skeleton'
import { useParsedConfig } from '@/hooks/useParsedConfig'
import { getDriverConnectionSummary, getTransportConnectionSummary } from '@/lib/connectionInfo'
import { ConnStateLabel } from '@/lib/constants'
import { instancePaths } from '@/lib/instancePaths'
import { driverRelations, orderedRules, runtimeSources } from '@/lib/ruleDependencies'
import { formatNumber, formatUptime } from '@/lib/utils'

/** Pure-CSS flow arrow between the three columns — decorative, so
 * aria-hidden; rotated 90° in the mobile stacked layout. */
const FlowArrow: React.FC = () => (
  <div className="flex items-center justify-center" aria-hidden="true">
    <div className="flex h-10 w-10 rotate-90 items-center justify-center rounded-full border border-primary/30 bg-primary/10 text-primary transition-transform md:rotate-0">
      <ArrowRight className="h-5 w-5" />
    </div>
  </div>
)

export const TopologyPage: React.FC = () => {
  const { t, i18n } = useTranslation()
  const { id } = useParams<{ id: string }>()
  const paths = instancePaths(id)
  const {
    data: serverInfo,
    isError: serverInfoError,
    isLoading: serverInfoLoading,
  } = useServerInfo()
  const { data: driversData, isError: driversError, isLoading: driversLoading } = useDrivers()
  const {
    data: transportsData,
    isError: transportsError,
    isLoading: transportsLoading,
  } = useTransports()
  const { data: stats, isError: statsError } = useStats()
  const { data: rulesData, isError: rulesError } = useRules()
  const { data: configsData } = useConfigs()
  const { data: rawYaml } = useConfigRaw()

  const drivers = driversData?.drivers || []
  const transports = transportsData?.transports || []
  const rules = rulesData?.rules || []
  const activeRules = useMemo(() => rules.filter((r) => !r.disabled), [rules])
  const sortedRules = useMemo(() => orderedRules(rules), [rules])

  // Parse the raw config YAML once for connection-summary lookups. The raw
  // config is not polled (no refetchInterval), so this only re-parses when the
  // config is edited via PUT /configs.
  const config = useParsedConfig(rawYaml)

  // Prefer the status `endpoint` field; fall back to parsing the raw YAML
  // when it is absent.
  const driverConnSummaries = useMemo(() => {
    const m = new Map<string, string>()
    for (const d of drivers) m.set(d.name, d.endpoint ?? getDriverConnectionSummary(config, d.name))
    return m
  }, [config, drivers])
  const transportConnSummaries = useMemo(() => {
    const m = new Map<string, string>()
    for (const tr of transports)
      m.set(tr.name, tr.endpoint ?? getTransportConnectionSummary(config, tr.name))
    return m
  }, [config, transports])

  // Name what failed, per query.
  const failedQueries = useMemo(() => {
    const f: string[] = []
    if (serverInfoError) f.push(t('topology.errServerInfo'))
    if (driversError) f.push(t('topology.errDrivers'))
    if (transportsError) f.push(t('topology.errTransports'))
    if (statsError) f.push(t('topology.errStats'))
    if (rulesError) f.push(t('topology.errRules'))
    return f
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t/i18n stable per language
  }, [serverInfoError, driversError, transportsError, statsError, rulesError, t])

  const [hovered, setHovered] = useState<string | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const selected = hovered ?? focused ?? pinned
  const edges = useMemo(
    () =>
      selected
        ? driverRelations({
            driver: config?.drivers?.find((d) => d.name === selected) ?? { name: selected },
            groups: config?.['rule-groups'],
            transports: config?.transports,
            rules: runtimeSources(rules, config),
          })
        : [],
    [selected, config, rules],
  )
  const activeEdges = edges.filter(
    ({ relation }) => relation !== 'disabled' && relation !== 'shadowed',
  )
  const relatedRuleNames = new Set(activeEdges.map(({ rule }) => rule.name))
  const relatedTransportNames = new Set(
    activeEdges.flatMap(({ targets, fallbacks }) => [...targets, ...fallbacks]),
  )
  const isHighlighted = (kind: 'driver' | 'rule' | 'transport', name: string): boolean => {
    if (!selected) return false
    if (kind === 'driver') return name === selected
    if (kind === 'rule') return relatedRuleNames.has(name)
    return relatedTransportNames.has(name)
  }

  if (!paths) return <Navigate to="/" replace />
  const missingInfo = serverInfoLoading
    ? t('common.loading')
    : serverInfoError
      ? t('common.error')
      : t('common.unknown')
  const identityField = (value: unknown) =>
    typeof value === 'string' && value.trim() ? value : missingInfo
  const nodeName = identityField(serverInfo?.name)

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t('topology.title')}</h1>
        <p className="text-sm text-muted-foreground mt-1">{t('topology.subtitle')}</p>
      </div>

      {failedQueries.length > 0 && (
        <Card className="border-destructive/40 bg-destructive/5 p-4">
          <div className="flex items-center gap-2 text-xs text-destructive">
            <AlertCircle className="w-4 h-4" />
            <span>
              {t('topology.loadFailed', {
                failed: new Intl.ListFormat(i18n.language).format(failedQueries),
              })}
            </span>
          </div>
        </Card>
      )}

      {/* Node Identity */}
      {configsData?.global && (
        <Card className="border-border bg-card p-4">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{t('topology.nodeId')}:</span>
              <span className="font-mono font-semibold text-primary">{nodeName}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{t('topology.version')}:</span>
              <span className="font-mono">{identityField(serverInfo?.version)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{t('topology.listen')}:</span>
              <span className="font-mono">{configsData.global.api?.listen || '—'}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{t('topology.logLevel')}:</span>
              <span className="font-mono">{configsData.global['log-level'] || 'info'}</span>
            </div>
          </div>
        </Card>
      )}

      {/* Visual Interactive Architecture Diagram */}
      <Card className="border-border bg-card p-6 overflow-hidden">
        <div className="flex flex-col md:flex-row items-stretch justify-between gap-6">
          {/* Southbound Layer */}
          <div className="flex-1 w-full space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center space-x-1.5">
              <Cpu className="w-3.5 h-3.5 text-primary" />
              <span>{t('topology.southboundDevices', { count: drivers.length })}</span>
            </div>

            <div className="space-y-2">
              {/* Loading is not "no drivers" — the dashed empty state
                   renders only once the query has settled. */}
              {driversLoading && drivers.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-4">
                  <img src="/logo-animated.svg" alt="CoreC" className="h-8 w-8" />
                  <InlinePanelSkeleton rows={3} className="w-full p-0" />
                </div>
              ) : drivers.length === 0 ? (
                <div className="p-3 rounded-lg border border-dashed text-xs text-muted-foreground text-center">
                  {t('topology.noDrivers', { defaultValue: 'No southbound drivers attached' })}
                </div>
              ) : (
                drivers.map((d) => {
                  const st = ConnStateLabel[d.state] || ConnStateLabel[0]
                  const connSummary = driverConnSummaries.get(d.name) ?? ''
                  return (
                    <div key={d.name} className="space-y-1">
                      <Link
                        data-testid={`topo-driver-${d.name}`}
                        to={paths.driver(d.name)}
                        onFocus={() => setFocused(d.name)}
                        onBlur={() => setFocused(null)}
                        onMouseEnter={() => setHovered(d.name)}
                        onMouseLeave={() => setHovered(null)}
                        className={`p-3 rounded-lg border bg-card flex items-center justify-between text-xs transition-colors hover:border-primary/40 hover:underline ${
                          isHighlighted('driver', d.name)
                            ? 'border-primary/60 bg-primary/10'
                            : 'border-border'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${st.dotColor}`} />
                          <div className="min-w-0">
                            <div className="font-semibold text-foreground truncate">{d.name}</div>
                            <div className="text-xs text-muted-foreground font-mono truncate">
                              {d.type}
                            </div>
                            {connSummary && (
                              <div className="text-xs text-muted-foreground/70 font-mono truncate">
                                {connSummary}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Badge variant="outline" className="text-xs">
                            {t('topology.tagsCount', { count: d.tag_count })}
                          </Badge>
                          <Badge variant="outline" className={`text-xs ${st.badgeColor}`}>
                            {t(st.key)}
                          </Badge>
                        </div>
                      </Link>
                      <button
                        type="button"
                        aria-pressed={pinned === d.name}
                        aria-controls="driver-flow"
                        className="rounded px-2 py-1 text-xs text-primary hover:underline focus-visible:ring-2 aria-pressed:bg-primary/10"
                        onClick={() => setPinned(pinned === d.name ? null : d.name)}
                      >
                        {t('ruleFlow.inspect', { name: d.name })}
                      </button>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          <FlowArrow />

          {/* CoreC Engine Node */}
          <div className="shrink-0 flex flex-col items-center justify-center p-6 rounded-3xl squircle bg-primary/5 border-2 border-primary/30 shadow-xl glow-primary text-center max-w-xs w-full">
            <div className="w-12 h-12 rounded-lg bg-primary text-primary-foreground flex items-center justify-center mb-3 shadow-lg">
              <Radio className="w-6 h-6 animate-pulse" />
            </div>
            <div className="font-bold text-base text-foreground">{nodeName}</div>
            <div className="text-xs text-primary font-mono font-medium mt-0.5">
              {t('topology.status')}: {stats?.status || '—'}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {t('topology.uptime')}: {formatUptime(stats?.uptime || 0)}
            </div>
            <div className="text-xs text-muted-foreground mt-2 border-t border-border pt-2 w-full space-y-1">
              <div>
                {t('topology.throughput')}: {stats?.points_per_sec?.toFixed(1) || '0.0'}{' '}
                {t('topology.throughputUnit')}
              </div>
              <div>
                {t('topology.read')}: {formatNumber(stats?.total_read || 0)} · {t('topology.pub')}:{' '}
                {formatNumber(stats?.total_publish || 0)}
              </div>
              <div>{t('topology.tagline')}</div>
            </div>
          </div>

          <FlowArrow />

          {/* Northbound Layer */}
          <div className="flex-1 w-full space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center space-x-1.5">
              <Send className="w-3.5 h-3.5 text-primary" />
              <span>{t('topology.northboundSinks', { count: transports.length })}</span>
            </div>

            <div className="space-y-2">
              {transportsLoading && transports.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-4">
                  <img src="/logo-animated.svg" alt="CoreC" className="h-8 w-8" />
                  <InlinePanelSkeleton rows={3} className="w-full p-0" />
                </div>
              ) : transports.length === 0 ? (
                <div className="p-3 rounded-lg border border-dashed text-xs text-muted-foreground text-center">
                  {t('topology.noTransports', {
                    defaultValue: 'No northbound transports attached',
                  })}
                </div>
              ) : (
                transports.map((transport) => {
                  const st = ConnStateLabel[transport.state] || ConnStateLabel[0]
                  const connSummary = transportConnSummaries.get(transport.name) ?? ''
                  return (
                    <Link
                      key={transport.name}
                      data-testid={`topo-transport-${transport.name}`}
                      to={paths.transport(transport.name)}
                      className={`block p-3 rounded-lg border bg-card text-xs transition-colors hover:border-primary/40 hover:underline ${
                        isHighlighted('transport', transport.name)
                          ? 'border-primary/60 bg-primary/10'
                          : 'border-border'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${st.dotColor}`} />
                          <div className="min-w-0">
                            <div className="font-semibold text-foreground truncate">
                              {transport.name}
                            </div>
                            <div className="text-xs text-muted-foreground font-mono truncate">
                              {transport.type}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Badge variant="outline" className="text-xs">
                            {t('topology.publishedSent', {
                              count: formatNumber(transport.published),
                            })}
                          </Badge>
                          <Badge variant="outline" className={`text-xs ${st.badgeColor}`}>
                            {t(st.key)}
                          </Badge>
                        </div>
                      </div>
                      {(connSummary ||
                        transport.failed ||
                        transport.received ||
                        transport.queue_size ||
                        transport.dropped_commands) && (
                        <div className="mt-1.5 flex items-center justify-between gap-2 pl-4">
                          <div className="text-xs text-muted-foreground/70 font-mono truncate min-w-0">
                            {connSummary}
                          </div>
                          <div className="text-xs text-muted-foreground font-mono shrink-0 flex items-center gap-2">
                            <span>
                              {t('topology.received', { defaultValue: 'rcv' })}:
                              {formatNumber(transport.received)}
                            </span>
                            <span className="text-status-error">
                              {t('topology.failed', { defaultValue: 'fail' })}:
                              {formatNumber(transport.failed)}
                            </span>
                            <span>
                              {t('topology.queueSize', { defaultValue: 'q' })}:
                              {transport.queue_size}
                            </span>
                            <span className="text-status-warning">
                              {t('topology.droppedCmds', { defaultValue: 'drop' })}:
                              {formatNumber(transport.dropped_commands)}
                            </span>
                          </div>
                        </div>
                      )}
                    </Link>
                  )
                })
              )}
            </div>
          </div>
        </div>
      </Card>

      <div id="driver-flow" aria-live="polite">
        {selected && (
          <Card className="space-y-2 p-4 text-xs break-words">
            <h2 className="font-semibold">{t('ruleFlow.inspect', { name: selected })}</h2>
            {(!config || !rulesData || rulesError) && <p>{t('ruleFlow.unavailable')}</p>}
            {rulesData && config && !edges.length && <p>{t('drivers.noRelatedRules')}</p>}
            <ol className="space-y-2">
              {edges.map(({ rule, relation, targets, fallbacks }) => (
                <li key={rule.name}>
                  <strong>{t(`ruleFlow.${relation}`)}</strong> · #{rule.priority} {rule.name} →{' '}
                  {rule.action}
                  {targets.length > 0 && ` → ${targets.join(', ')}`}
                  {fallbacks.length > 0 && ` · ${t('ruleFlow.fallback')}: ${fallbacks.join(', ')}`}
                </li>
              ))}
            </ol>
          </Card>
        )}
      </div>
      {/* Rule Pipeline */}
      {rules.length > 0 && (
        <Card className="border-border bg-card p-4">
          <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center space-x-1.5 mb-3">
            <GitBranch className="w-3.5 h-3.5 text-status-warning" />
            <span>
              {t('topology.rulePipelineActive', {
                active: activeRules.length,
                total: rules.length,
              })}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {sortedRules.map((rule) => (
              <Link
                key={rule.index}
                data-testid={`topo-rule-${rule.name}`}
                to={paths.rules}
                className={`px-3 py-1.5 rounded-lg border text-xs flex items-center gap-2 transition-colors hover:underline ${
                  rule.disabled
                    ? 'border-border/40 bg-muted/20 opacity-50'
                    : 'border-status-warning/30 bg-status-warning/5'
                } ${isHighlighted('rule', rule.name) ? 'border-primary/70 bg-primary/10' : ''}`}
              >
                <span className="font-mono text-xs text-muted-foreground">#{rule.priority}</span>
                <span className="font-semibold text-foreground">{rule.name}</span>
                <Badge variant="outline" className="text-xs">
                  {rule.action}
                </Badge>
                {rule.continue && (
                  <Badge variant="outline" className="text-xs text-primary">
                    {t('rules.continue')}
                  </Badge>
                )}
                {rule.disabled && (
                  <Badge variant="outline" className="text-xs text-muted-foreground">
                    {t('topology.off')}
                  </Badge>
                )}
                {(rule.hit_count > 0 || rule.miss_count > 0) && (
                  <span className="text-xs text-muted-foreground font-mono">
                    {rule.hit_count}↑/{rule.miss_count}↓
                  </span>
                )}
              </Link>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}
