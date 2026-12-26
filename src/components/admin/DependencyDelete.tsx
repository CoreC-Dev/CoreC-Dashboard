import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import { useRules } from '@/api/hooks'
import { DeleteEntityConfirm } from '@/components/admin/DeleteEntityConfirm'
import { Button } from '@/components/ui/button'
import { dumpConfigYaml } from '@/lib/configYaml'
import {
  dependencies,
  type Reference,
  replacementOptions,
  replaceTransport,
} from '@/lib/entityDependencies'
import { runtimeSources } from '@/lib/ruleDependencies'
import { useConfigStore } from '@/stores/configStore'
import type { CoreCConfig } from '@/types/config'

interface Props {
  kind: 'drivers' | 'transports'
  name: string | null
  live: CoreCConfig | null
  onClose: () => void
  onDelete: () => void
}

interface Undo {
  before: CoreCConfig
  after: CoreCConfig
  saved: CoreCConfig
  generation: number
  version?: string
  name: string
}

/** Undo is valid only for the exact local result, before another edit, apply or reconnect. */
export function DependencyDelete(props: Props) {
  const { t } = useTranslation()
  const [undo, setUndo] = useState<Undo>()
  const working = useConfigStore((s) => s.workingConfig)
  const saved = useConfigStore((s) => s.savedConfig)
  const version = useConfigStore((s) => s.workingETag)
  function canUndo(item: Undo) {
    const state = useConfigStore.getState()
    return (
      item.after === state.workingConfig &&
      item.saved === state.savedConfig &&
      item.version === state.workingETag &&
      item.generation === getConnectionGeneration()
    )
  }
  function remove(replacement: string) {
    const state = useConfigStore.getState()
    if (!working || state.workingConfig !== working || state.savedConfig !== saved) return
    if (replacement && props.name && saved && props.kind === 'transports') {
      const next = replaceTransport(working, props.name, replacement)
      if (!next || state.loadFromYaml(dumpConfigYaml(next)) !== null) return
      props.onClose()
    } else props.onDelete()
    const after = useConfigStore.getState().workingConfig
    if (saved && props.name && after && after !== working) {
      setUndo({
        before: working,
        after,
        name: props.name,
        saved,
        version,
        generation: getConnectionGeneration(),
      })
    }
  }
  return (
    <>
      {undo && canUndo(undo) && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-xs"
        >
          {t('ruleFlow.deleted', { name: undo.name })}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              if (canUndo(undo)) useConfigStore.getState().loadFromYaml(dumpConfigYaml(undo.before))
              setUndo(undefined)
            }}
          >
            {t('ruleFlow.undo')}
          </Button>
        </div>
      )}
      {working && props.name && (
        <Impact
          key={props.name}
          {...props}
          name={props.name}
          working={working}
          saved={saved}
          remove={remove}
        />
      )}
    </>
  )
}

function Impact({
  name,
  kind,
  live,
  onClose,
  working,
  saved,
  remove,
}: Props & {
  name: string
  working: CoreCConfig
  saved: CoreCConfig | null
  remove: (replacement: string) => void
}) {
  const { t } = useTranslation()
  const [replacement, setReplacement] = useState('')
  const { data, isError } = useRules()
  const draft = dependencies(kind, name, working)
  const options =
    kind === 'transports' && draft.length && saved ? replacementOptions(working, name) : []
  const rows = new Map<string, { edge: Reference; sources: string[] }>()
  function add(edges: Reference[], source: string) {
    for (const edge of edges) {
      const key = JSON.stringify(edge)
      const row = rows.get(key) ?? { edge, sources: [] }
      row.sources.push(source)
      rows.set(key, row)
    }
  }
  add(draft, t('ruleFlow.draft'))
  if (saved) add(dependencies(kind, name, saved), t('ruleFlow.saved'))
  if (live) add(dependencies(kind, name, live), t('ruleFlow.server'))
  if (data?.rules)
    add(
      dependencies(kind, name, live ?? saved ?? {}, runtimeSources(data.rules, live ?? saved)),
      t('ruleFlow.runtime'),
    )
  return (
    <DeleteEntityConfirm
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(`${kind}.deleteTitle`)}
      description={t(`${kind}.deleteConfirm`, { name })}
      onConfirm={() => remove(replacement)}
    >
      <div className="max-h-[50dvh] space-y-2 overflow-y-auto break-words text-xs">
        {(!data?.rules || !live || isError) && <p role="status">{t('ruleFlow.unavailable')}</p>}
        {!!rows.size && (
          <div className="rounded border border-status-warning/40 bg-status-warning/10 p-3">
            <p className="font-semibold">
              {t(`${kind}.deleteDependentRules`, { count: rows.size })}
            </p>
            <ul className="my-2 space-y-1">
              {[...rows].map(([key, { edge, sources }]) => (
                <li key={key}>
                  <span className="font-mono">
                    {edge.name} → {edge.action}
                  </span>{' '}
                  · <strong>{t(`ruleFlow.${edge.relation}`)}</strong>
                  {edge.targets.length > 0 && ` → ${edge.targets.join(', ')}`}
                  {edge.fallbacks.length > 0 &&
                    ` · ${t('ruleFlow.fallback')}: ${edge.fallbacks.join(', ')}`}
                  <p className="text-muted-foreground">{sources.join(' / ')}</p>
                </li>
              ))}
            </ul>
            {draft.length > 0 && !replacement && <p>{t(`${kind}.deleteDependentHint`)}</p>}
          </div>
        )}
        {kind === 'transports' &&
          draft.length > 0 &&
          (options.length ? (
            <label className="block font-medium">
              {t('ruleFlow.replace')}
              <select
                className="mt-1 block w-full rounded border bg-background p-2"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
              >
                <option value="">{t('ruleFlow.manual')}</option>
                {options.map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            </label>
          ) : (
            <p>{t('ruleFlow.noReplacement')}</p>
          ))}
        {replacement && <p role="status">{t('ruleFlow.rewrite', { name, replacement })}</p>}
      </div>
    </DeleteEntityConfirm>
  )
}
