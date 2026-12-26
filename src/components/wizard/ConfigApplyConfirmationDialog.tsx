/** Shared diff and explicit confirmation gate for configuration reloads and restores. */
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react'
import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { ConfigImpact } from '@/components/wizard/ConfigImpact'
import type { ConfigPreflight } from '@/hooks/useConfigPreflight'
import { compareConfigPreview } from '@/hooks/useConfigPut'
import { cn } from '@/lib/cn'
import { jsonDeepEqual as sameConfigValue } from '@/lib/configHelpers'
import { maskedEntityPreview } from '@/lib/registryAdapter'
import { computeLcsDiff } from '@/lib/yamlDiff'

type DiffConfig = {
  drivers?: { name: string }[]
  transports?: { name: string }[]
  rules?: { name: string }[]
  global?: unknown
  node?: unknown
  'rule-providers'?: unknown
  'rule-groups'?: unknown
}

export interface ConfigDiffSummary {
  /** Per-section counts. */
  drivers: { added: number; removed: number; modified: number }
  transports: { added: number; removed: number; modified: number }
  rules: { added: number; removed: number; modified: number }
  global: boolean
  node: boolean
  'rule-providers': boolean
  'rule-groups': boolean
  /** Total number of changed entities. */
  totalChanges: number
  /** Whether any changed section requires an engine restart. */
  requiresRestart: boolean
}

/**
 * Compute a structural diff between two config snapshots by entity name.
 * Used to show a human-readable summary alongside the raw YAML diff.
 */
export function computeConfigDiff(
  before: DiffConfig | null,
  after: DiffConfig | null,
): ConfigDiffSummary {
  const byName = (items?: { name: string }[]) => {
    const result = new Map<string, { name: string }>()
    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item?.name === 'string') result.set(item.name, item)
      }
    }
    return result
  }
  const diffArrays = (a?: { name: string }[], b?: { name: string }[]) => {
    const aMap = byName(a)
    const bMap = byName(b)

    let added = 0
    let removed = 0
    let modified = 0

    for (const name of bMap.keys()) {
      if (!aMap.has(name)) added++
    }
    for (const [name, aEntity] of aMap) {
      const bEntity = bMap.get(name)
      if (!bEntity) removed++
      else if (!sameConfigValue(aEntity, bEntity)) modified++
    }

    return { added, removed, modified }
  }

  const drivers = diffArrays(before?.drivers, after?.drivers)
  const transports = diffArrays(before?.transports, after?.transports)
  const rules = diffArrays(before?.rules, after?.rules)
  const global = !sameConfigValue(before?.global, after?.global)
  const node = !sameConfigValue(before?.node, after?.node)
  const ruleProviders = !sameConfigValue(before?.['rule-providers'], after?.['rule-providers'])
  const ruleGroups = !sameConfigValue(before?.['rule-groups'], after?.['rule-groups'])

  const totalChanges =
    drivers.added +
    drivers.removed +
    drivers.modified +
    transports.added +
    transports.removed +
    transports.modified +
    rules.added +
    rules.removed +
    rules.modified +
    (global ? 1 : 0) +
    (node ? 1 : 0) +
    (ruleProviders ? 1 : 0) +
    (ruleGroups ? 1 : 0)

  // Sections that require engine restart: global (api/engine/buffer),
  // node, rule-providers, rule-groups. Drivers/transports/rules are
  // hot-updatable (log-level, tags, settings can change at runtime).
  const restartField = (config: typeof before, key: string) =>
    (config?.global as Record<string, unknown> | undefined)?.[key]
  const requiresRestart =
    node ||
    ruleProviders ||
    ruleGroups ||
    ['api', 'engine', 'buffer', 'log-format'].some(
      (key) => !sameConfigValue(restartField(before, key), restartField(after, key)),
    )

  return {
    drivers,
    transports,
    rules,
    global,
    node,
    'rule-providers': ruleProviders,
    'rule-groups': ruleGroups,
    totalChanges,
    requiresRestart,
  }
}

/**
 * Simple line-level diff between two YAML strings.
 * Produces an array of { type: 'same'|'added'|'removed', text } entries.
 * Delegates to the shared LCS implementation in @/lib/yamlDiff.
 */
export interface DiffLine {
  type: 'same' | 'added' | 'removed'
  text: string
}

export function computeLineDiff(before: string, after: string): DiffLine[] {
  return computeLcsDiff(before, after).map((l) => ({
    type: l.type === 'equal' ? ('same' as const) : l.type,
    text: l.text,
  }))
}

export interface ConfigApplyConfirmationDialogProps {
  open: boolean
  source: 'form' | 'yaml' | 'entity' | 'backup'
  backup?: string
  preflight: ConfigPreflight
  onOpenChange: (open: boolean) => void
  /** Before YAML (saved config). null = new config (everything is "added"). */
  beforeYaml: string | null
  /** After YAML (working config — what will be applied). */
  afterYaml: string
  comparison?: ReturnType<typeof compareConfigPreview>
  /** Original form source when a generated document needs explicit review. */
  regeneratedFrom?: string
  /** Structural diff summary (pre-computed by caller or computed here). */
  diff?: ConfigDiffSummary
  /** Whether the apply is in progress (disables controls). */
  applying: boolean
  /** Called when the user confirms. */
  onConfirm: () => void
  /** Optional validation errors to display (from validateFullConfig). */
  validationErrors?: string[]
  /** Optional non-blocking validation warnings (e.g. idle-mode hints). */
  validationWarnings?: string[]
  /** Optional apply-time error to display when the PUT /configs failed. */
  applyError?: string
  /** A stale draft must be reconciled, not resubmitted. */
  conflict?: boolean
}

export const ConfigApplyConfirmationDialog: React.FC<ConfigApplyConfirmationDialogProps> = ({
  open,
  preflight,
  source,
  backup,
  onOpenChange,
  beforeYaml,
  afterYaml,
  comparison,
  regeneratedFrom,
  diff,
  applying = false,
  onConfirm,
  validationErrors,
  validationWarnings,
  applyError,
  conflict,
}) => {
  const { t } = useTranslation()

  const parsedPair = useMemo(
    () =>
      open && comparison === undefined ? compareConfigPreview(beforeYaml, afterYaml) : comparison,
    [open, comparison, beforeYaml, afterYaml],
  )
  const lineDiff = useMemo(() => {
    if (!open || beforeYaml === afterYaml) return []
    // The raw editor must show the exact source, including comments and formatting
    // alongside real changes. Quick-edit must not echo stored or typed secrets.
    if (source !== 'entity') return computeLineDiff(beforeYaml ?? '', afterYaml)
    if (!parsedPair?.changed) return []
    return computeLineDiff(
      maskedEntityPreview(beforeYaml ?? '', parsedPair.before),
      maskedEntityPreview(
        afterYaml,
        parsedPair.after,
        parsedPair.before,
        t('applyDialog.secretChanged'),
      ),
    )
  }, [open, source, beforeYaml, afterYaml, parsedPair, t])

  const sourceDiff = useMemo(
    () =>
      open && regeneratedFrom && regeneratedFrom !== beforeYaml
        ? computeLineDiff(regeneratedFrom, afterYaml)
        : [],
    [open, regeneratedFrom, beforeYaml, afterYaml],
  )
  const summary = useMemo(() => {
    if (!open) return computeConfigDiff(null, null)
    if (diff) return diff
    return parsedPair
      ? computeConfigDiff(parsedPair.before, parsedPair.after)
      : computeConfigDiff(null, null)
  }, [open, diff, parsedPair])
  const hasEffectiveChanges = parsedPair?.changed === true
  const noChanges = parsedPair?.changed === false
  const showError =
    applyError &&
    !(noChanges && applyError === t('configCenter.noEffectiveChanges')) &&
    !(!parsedPair && applyError === t('applyDialog.comparisonUnavailable'))

  const hasValidationErrors = validationErrors && validationErrors.length > 0
  const hasValidationWarnings = validationWarnings && validationWarnings.length > 0

  if (!open) return null
  const authorized = preflight.state === 'ready' || preflight.state === 'unsupported'
  const restoring = source === 'backup'
  return (
    <AlertDialog open={open} onOpenChange={(v) => !applying && onOpenChange(v)}>
      <AlertDialogContent className="max-w-4xl max-h-[90vh] flex flex-col">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-base flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-status-warning" />
            {t(restoring ? 'config.backupsRestoreTitle' : 'applyDialog.title')}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-xs">
            {noChanges && !conflict
              ? t('applyDialog.noEffectiveChanges')
              : t(restoring ? 'config.backupsRestoreDesc' : 'applyDialog.description')}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="min-h-0 space-y-3 overflow-y-auto break-words [overflow-wrap:anywhere]">
          {(!noChanges || conflict) && (
            <ConfigImpact
              preflight={preflight}
              source={source}
              backup={backup}
              estimatedRestart={summary.requiresRestart}
            />
          )}

          {regeneratedFrom && (
            <div className="space-y-2 rounded-md border border-status-warning/30 bg-status-warning/10 p-2.5 text-xs">
              <p role="alert">{t('applyDialog.regeneratedWarning')}</p>
              {sourceDiff.length > 0 && (
                <>
                  <p className="font-semibold">{t('applyDialog.sourceComparison')}</p>
                  <pre className="max-h-[30vh] overflow-auto whitespace-pre-wrap break-all">
                    {sourceDiff.map((line, index) => (
                      <span className="block" key={index}>
                        {line.type === 'added' ? '+ ' : line.type === 'removed' ? '− ' : '  '}
                        {line.text}
                      </span>
                    ))}
                  </pre>
                </>
              )}
            </div>
          )}
          {/* Validation errors (if any) */}
          {hasValidationErrors && (
            <div className="rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive space-y-1">
              <div className="font-semibold">{t('applyDialog.validationErrors')}</div>
              {validationErrors!.map((err, i) => (
                <div key={i} className="font-mono">
                  • {err}
                </div>
              ))}
            </div>
          )}

          {hasValidationWarnings && (
            <div
              role="alert"
              className="rounded-md border border-status-warning/30 bg-status-warning/10 p-2.5 text-xs text-status-warning dark:text-status-warning space-y-1"
            >
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t('applyDialog.validationWarnings')}
              </div>
              {validationWarnings!.map((warn, i) => (
                <div key={i} className="font-mono">
                  • {warn}
                </div>
              ))}
            </div>
          )}

          {/* Apply-time error (PUT /configs failed) */}
          {showError && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive space-y-1"
            >
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t('applyDialog.applyError')}
              </div>
              <div className="font-mono break-all">{applyError}</div>
            </div>
          )}

          {/* Change summary */}
          <div className="flex flex-wrap gap-2">
            <ChangeBadge label={t('applyDialog.drivers')} counts={summary.drivers} />
            <ChangeBadge label={t('applyDialog.transports')} counts={summary.transports} />
            <ChangeBadge label={t('applyDialog.rules')} counts={summary.rules} />
            {summary.global && (
              <Badge variant="outline" className="text-xs gap-1">
                {t('applyDialog.global')} <span className="text-status-warning">●</span>
              </Badge>
            )}
            {summary.node && (
              <Badge variant="outline" className="text-xs gap-1">
                {t('applyDialog.node')} <span className="text-status-warning">●</span>
              </Badge>
            )}
            {summary['rule-providers'] && (
              <Badge variant="outline" className="text-xs gap-1">
                {t('applyDialog.ruleProviders')} <span className="text-status-warning">●</span>
              </Badge>
            )}
            {summary['rule-groups'] && (
              <Badge variant="outline" className="text-xs gap-1">
                {t('applyDialog.ruleGroups')} <span className="text-status-warning">●</span>
              </Badge>
            )}
          </div>

          {!parsedPair && preflight.state !== 'checking' && (
            <p role="status" className="text-muted-foreground">
              {t('applyDialog.comparisonUnavailable')}
            </p>
          )}
          {!noChanges && lineDiff.length > 0 && (
            <div className="flex-1 overflow-auto rounded-md border bg-muted/20 min-h-[200px] max-h-[40vh]">
              <pre className="text-xs font-mono leading-relaxed p-2">
                {lineDiff.map((line, i) => (
                  <div
                    key={i}
                    className={cn(
                      'px-1',
                      line.type === 'added' &&
                        'bg-status-running/10 text-status-running dark:text-status-running',
                      line.type === 'removed' &&
                        'bg-status-error/10 text-status-error dark:text-status-error line-through',
                    )}
                  >
                    <span className="select-none inline-block w-4 text-muted-foreground/50">
                      {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                    </span>
                    {line.text || ' '}
                  </div>
                ))}
              </pre>
            </div>
          )}
          {noChanges && lineDiff.length > 0 && (
            <details className="space-y-2">
              <summary className="cursor-pointer font-medium">
                {t('applyDialog.textOnlyDiff')}
              </summary>
              <pre className="max-h-[30vh] overflow-auto whitespace-pre-wrap break-all font-mono">
                {lineDiff
                  .filter((line) => line.type !== 'same')
                  .map((line, index) => (
                    <span className="block" key={index}>
                      {line.type === 'added' ? '+ ' : '− '}
                      {line.text}
                    </span>
                  ))}
              </pre>
            </details>
          )}
        </div>

        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel disabled={applying} className="h-8 text-xs">
            {t('wizard.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={(e) => {
              e.preventDefault()
              onConfirm()
            }}
            disabled={
              applying ||
              conflict ||
              !hasEffectiveChanges ||
              hasValidationErrors ||
              !authorized ||
              !!applyError
            }
            className={cn('h-8 text-xs danger-pulse', hasValidationErrors && 'opacity-50')}
          >
            {applying ? (
              <>
                <Loader2 className="h-3 w-3 mr-1.5 animate-spin" />
                {t('applyDialog.applying')}
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3 w-3 mr-1.5" />
                {t(
                  restoring
                    ? 'config.backupsRestoreConfirm'
                    : regeneratedFrom
                      ? 'applyDialog.applyRegenerated'
                      : 'applyDialog.confirmApply',
                )}
              </>
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

const ChangeBadge: React.FC<{
  label: string
  counts: { added: number; removed: number; modified: number }
}> = ({ label, counts }) => {
  const total = counts.added + counts.removed + counts.modified
  if (total === 0) return null

  return (
    <Badge variant="outline" className="text-xs gap-1.5">
      {label}
      {counts.added > 0 && <span className="text-status-running">+{counts.added}</span>}
      {counts.removed > 0 && <span className="text-status-error">-{counts.removed}</span>}
      {counts.modified > 0 && <span className="text-status-warning">~{counts.modified}</span>}
    </Badge>
  )
}
