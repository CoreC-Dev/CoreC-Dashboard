import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { currentRuleSite, runRuleTrial } from '@/api/ruleCaseTrial'
import { RuleCasesEditor, trialButton } from '@/components/ai/RuleCasesEditor'
import { RuleCasesTable, type SampleRow } from '@/components/ai/RuleCasesTable'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  boundaryCases,
  forgetSamples,
  hasSamples,
  readSamples,
  saveSamples,
} from '@/lib/ruleCaseSamples'
import type { RuleCaseScope, RuleCasesOutcome } from '@/types/ruleCases'
import { ruleExpressionSchema } from '@/types/rulePreview'

export const RuleCasesDirty = createContext<((dirty: boolean) => void) | undefined>(undefined)

function outcomeRows(result: RuleCasesOutcome): SampleRow[] {
  return result.cases.map((sample, i) => ({ sample, prediction: result.predictions?.[i] }))
}

export function RuleCasesBody({ result }: { result: RuleCasesOutcome }) {
  const { t } = useTranslation()
  if (!result.scope) {
    return (
      <div className="space-y-3 text-sm">
        <p>{t('aiRules.scope')}</p>
        <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{result.match}</pre>
        {result.predictions && <p>{t('aiRules.predictions')}</p>}
        <RuleCasesTable rows={outcomeRows(result)} outcome={result} />
      </div>
    )
  }
  return <RuleCasesBench scope={result.scope} initialMatch={result.match} initial={result} />
}

export function RuleCasesBench({
  scope,
  initialMatch,
  initial,
  generate,
}: {
  scope: RuleCaseScope
  initialMatch: string
  initial?: RuleCasesOutcome
  generate?: (expression: string) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const expression = useRef<HTMLTextAreaElement>(null)
  const [match, setMatch] = useState(initialMatch)
  const [rows, setRows] = useState<SampleRow[]>(() =>
    initial ? outcomeRows(initial) : boundaryCases(initialMatch).map((sample) => ({ sample })),
  )
  const [clean, setClean] = useState(rows)
  const [previous, setPrevious] = useState<SampleRow[]>()
  const [outcome, setOutcome] = useState(initial?.previewFailed ? undefined : initial)
  const [changed, setChanged] = useState(false)
  const [editing, setEditing] = useState<number>()
  const [confirm, setConfirm] = useState<'replace' | 'deleteSet'>()
  const [message, setMessage] = useState('')
  const [error, setError] = useState(initial?.previewFailed ? t('aiRules.failed') : '')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const dirty = useContext(RuleCasesDirty)
  const unsaved = match !== initialMatch || rows !== clean
  const invalid = !ruleExpressionSchema.safeParse(match).success
  const stale = !currentRuleSite(scope)
  const stored = hasSamples(scope)
  const locked = busy || stale

  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    dirty?.(unsaved)
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      dirty?.(false)
    }
  }, [dirty, unsaved])

  function invalidate() {
    setOutcome(undefined)
    setChanged(true)
    setMessage('')
    setError('')
  }
  function replace(next: SampleRow[]) {
    invalidate()
    setPrevious(rows)
    setRows(next)
  }
  function checkSite() {
    if (currentRuleSite(scope)) return true
    setError(t('aiRules.stale'))
    return false
  }
  function canRun() {
    if (invalid) expression.current?.focus()
    return !invalid && !pending.current && checkSite()
  }
  async function run() {
    if (!canRun()) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setOutcome(undefined)
    setChanged(false)
    setMessage('')
    setError('')
    try {
      const result = await runRuleTrial(
        scope,
        match,
        rows.map((row) => row.sample),
        controller.signal,
      )
      if (!controller.signal.aborted) setOutcome(result)
    } catch {
      if (!controller.signal.aborted && checkSite()) setError(t('aiRules.failed'))
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false)
        pending.current = null
      }
    }
  }
  function addBoundaries() {
    if (!canRun()) return
    const known = new Set(rows.map(({ sample }) => JSON.stringify(sample.point)))
    const next = [...rows]
    for (const sample of boundaryCases(match)) {
      if (next.length === 20) break
      if (!known.has(JSON.stringify(sample.point))) next.push({ sample })
    }
    if (next.length === rows.length) setMessage(t('aiRules.noRoom'))
    else replace(next)
  }
  function load() {
    if (!checkSite()) return
    setMessage('')
    try {
      const saved = readSamples(scope)
      if (!saved) throw new Error()
      const next = saved.map((sample) => ({ sample }))
      replace(next)
      setClean(next)
      setMessage(t('aiRules.loaded'))
    } catch {
      setError(t('aiRules.storageError'))
    }
  }
  function persist(action?: 'replace' | 'deleteSet') {
    if (!checkSite()) return
    if (!action && hasSamples(scope)) return setConfirm('replace')
    const remove = action === 'deleteSet'
    const ok = remove
      ? forgetSamples(scope)
      : saveSamples(
          scope,
          rows.map((row) => row.sample),
        )
    setMessage(ok ? t(remove ? 'aiRules.forgot' : 'aiRules.saved') : '')
    setError(ok ? '' : t('aiRules.storageError'))
    if (ok && !remove) setClean(rows)
  }
  const editorTitle =
    editing === rows.length ? t('aiRules.add') : t('aiRules.edit', { index: (editing ?? 0) + 1 })
  return (
    <div className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      {initial && <p>{t('aiRules.scope')}</p>}
      <div>
        <label className="font-medium" htmlFor={id}>
          {t('aiRules.expression')}
        </label>
        <Textarea
          ref={expression}
          id={id}
          className="min-h-20 font-mono text-base"
          required
          spellCheck={false}
          disabled={busy}
          value={match}
          aria-invalid={invalid}
          aria-describedby={`${id}-help${invalid ? ` ${id}-error` : ''}`}
          onChange={(event) => {
            invalidate()
            setMatch(event.target.value)
          }}
        />
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {t('aiRules.expressionHelp')}
        </p>
        {invalid && (
          <p id={`${id}-error`} className="text-destructive" role="alert">
            {t('aiRules.invalidExpression')}
          </p>
        )}
      </div>
      {initial ? <p>{t('aiRules.predictions')}</p> : <p>{t('aiRules.synthetic')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className={trialButton} onClick={run} disabled={locked || invalid}>
          {t(busy ? 'aiRules.running' : 'aiRules.run')}
        </Button>
        {stored && (
          <Button
            type="button"
            className={trialButton}
            variant="outline"
            onClick={load}
            disabled={locked}
          >
            {t('aiRules.load')}
          </Button>
        )}
        {generate && (
          <Button
            type="button"
            className={trialButton}
            variant="outline"
            disabled={locked || invalid}
            aria-describedby={`${id}-ai`}
            onClick={() => {
              if (canRun()) generate(match)
            }}
          >
            {t('aiRules.ai')}
          </Button>
        )}
      </div>
      {generate && (
        <p id={`${id}-ai`} className="text-muted-foreground text-xs">
          {t('aiRules.aiHelp')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {rows.length < 20 && (
          <>
            <Button
              type="button"
              className={trialButton}
              variant="outline"
              disabled={busy}
              onClick={() => setEditing(rows.length)}
            >
              {t('aiRules.add')}
            </Button>
            <Button
              type="button"
              className={trialButton}
              variant="outline"
              disabled={locked || invalid}
              onClick={addBoundaries}
            >
              {t('aiRules.boundaries')}
            </Button>
          </>
        )}
        {previous && (
          <Button
            type="button"
            className={trialButton}
            variant="outline"
            disabled={busy}
            onClick={() => {
              replace(previous)
              setPrevious(undefined)
            }}
          >
            {t('aiRules.undo')}
          </Button>
        )}
      </div>
      <div className="space-y-1">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            className={trialButton}
            variant="secondary"
            disabled={locked}
            aria-describedby={`${id}-save`}
            onClick={() => persist()}
          >
            {t('aiRules.save')}
          </Button>
          {stored && (
            <Button
              type="button"
              className={trialButton}
              variant="ghost"
              disabled={locked}
              onClick={() => setConfirm('deleteSet')}
            >
              {t('aiRules.forget')}
            </Button>
          )}
        </div>
        <p className="text-muted-foreground text-xs" id={`${id}-save`}>
          {t('aiRules.saveHelp')}
        </p>
      </div>
      {stale || error ? (
        <p role="alert" className="text-destructive">
          {stale ? t('aiRules.stale') : error}
        </p>
      ) : null}
      <div role="status">
        {busy ? t('aiRules.running') : message}
        {changed && <p>{t('aiRules.changed')}</p>}
      </div>
      <RuleCasesTable
        rows={match === initialMatch ? rows : rows.map(({ sample }) => ({ sample }))}
        outcome={outcome}
        disabled={busy}
        actions={{
          edit: setEditing,
          remove: (index) => replace(rows.filter((_, i) => i !== index)),
          expect: (index, expected) =>
            replace(
              rows.map((row, i) =>
                i !== index ? row : { ...row, sample: { ...row.sample, expected } },
              ),
            ),
        }}
      />
      {editing !== undefined && (
        <RuleCasesEditor
          title={editorTitle}
          sample={rows[editing]?.sample ?? boundaryCases(match)[0]}
          close={() => setEditing(undefined)}
          apply={(sample) => {
            const next = [...rows]
            next[editing] = { sample }
            replace(next)
            setEditing(undefined)
          }}
        />
      )}
      <AlertDialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined)
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle>
            {t(confirm === 'deleteSet' ? 'aiRules.forget' : 'aiRules.save')}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t(confirm === 'deleteSet' ? 'aiRules.deleteSet' : 'aiRules.replace', {
              name: scope.rule,
            })}
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => persist(confirm)}>
              {t(confirm === 'deleteSet' ? 'common.delete' : 'common.save')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
