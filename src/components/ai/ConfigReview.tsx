import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { getConnectionGeneration } from '@/api/activeConnection'
import { pendingPaths, receiptFor, stageReview } from '@/components/ai/configReviewStage'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { reviewProposalChanges } from '@/lib/configPatch'
import { driverObservation, readInstruction, reviewTarget } from '@/lib/configReview'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import { isYamlDirty, useConfigDraftStore } from '@/stores/configDraftStore'
import { useConfigStore } from '@/stores/configStore'
import type { AiTaskRequest } from '@/types/aiTask'
import type { ConfigProposalResult, ReviewInstruction } from '@/types/configProposal'

export type { ConfigProposalResult } from '@/types/configProposal'

interface ReviewProps {
  request: AiTaskRequest
  result: ConfigProposalResult | null
  run: (request: AiTaskRequest) => void
  busy: boolean
}

export function ConfigReview(props: ReviewProps) {
  return <ReviewForm key={props.request.taskId} {...props} />
}

function ReviewForm({ request, result, run, busy }: ReviewProps) {
  const { t } = useTranslation()
  const id = useId()
  const tasks = useAiTaskStore((s) => s.tasks)
  const record = tasks[request.taskId]
  const initial = readInstruction(record?.request.instruction ?? request.instruction)
  const [goal, setGoal] = useState(initial.goal)
  const [constraints, setConstraints] = useState(initial.constraints)
  const [optIn, setOptIn] = useState<ReviewInstruction['diagnosis']>()
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const goalRef = useRef<HTMLTextAreaElement>(null)
  const generation = useRef(getConnectionGeneration())
  const recent = Object.values(tasks)
    .flatMap((task) => {
      const observation = driverObservation(task, request)
      return observation ? [{ taskId: task.request.taskId, observation }] : []
    })
    .sort(
      (a, b) => Date.parse(b.observation.captured_at) - Date.parse(a.observation.captured_at),
    )[0]
  const include =
    !!recent &&
    optIn?.taskId === recent.taskId &&
    recent.observation.captured_at === optIn.capturedAt
  const sameGoal = goal.trim() === initial.goal && constraints === initial.constraints
  const locked = checking || busy
  const generate = () => {
    if (locked) return
    const instruction = JSON.stringify({
      goal: goal.trim(),
      constraints,
      diagnosis: include ? optIn : undefined,
    })
    if (!goal.trim() || instruction.length > 2000) {
      setError(t('configReview.invalidGoal'))
      goalRef.current?.focus()
      return
    }
    if (
      optIn &&
      (!include || !driverObservation(useAiTaskStore.getState().tasks[optIn.taskId], request))
    ) {
      setOptIn(undefined)
      setError(t('configReview.expired'))
      return
    }
    setError('')
    run({ ...request, instruction, createdAt: new Date().toISOString() })
  }
  return (
    <div className="space-y-4 text-sm">
      <form
        aria-label={t('configReview.review')}
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          generate()
        }}
      >
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {t('configReview.scope', { name: request.target.name })}
        </p>
        <div className="space-y-1">
          <label className="font-medium" htmlFor={`${id}-goal`}>
            {t('configReview.goal')}
          </label>
          <Textarea
            ref={goalRef}
            id={`${id}-goal`}
            name="goal"
            required
            rows={2}
            className="min-h-16 text-base"
            disabled={locked}
            aria-invalid={!!error}
            aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
            placeholder={t('configReview.goalExample')}
            value={goal}
            onChange={(event) => {
              setGoal(event.target.value)
              setError('')
            }}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-constraints`}>{t('configReview.constraints')}</label>
          <Textarea
            id={`${id}-constraints`}
            name="constraints"
            rows={2}
            className="min-h-16 text-base"
            disabled={locked}
            placeholder={t('configReview.constraintExample')}
            value={constraints}
            onChange={(event) => {
              setConstraints(event.target.value)
              setError('')
            }}
          />
        </div>
        {recent && (
          <div>
            <label className="flex gap-2 min-h-11 items-center" htmlFor={`${id}-observe`}>
              <input
                type="checkbox"
                id={`${id}-observe`}
                name="observation"
                disabled={locked}
                checked={include}
                onChange={(event) => {
                  setError('')
                  setOptIn(
                    event.target.checked
                      ? { taskId: recent.taskId, capturedAt: recent.observation.captured_at }
                      : undefined,
                  )
                }}
              />
              {t('configReview.include', { at: recent.observation.captured_at })}
            </label>
            <p className="font-mono text-xs">{JSON.stringify(recent.observation.values)}</p>
          </div>
        )}
        {error && (
          <p role="alert" id={`${id}-error`} className="text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={locked} className="h-auto whitespace-normal py-2">
          {t(result || record ? 'configReview.regenerate' : 'configReview.generate')}
        </Button>
      </form>
      {result &&
        !busy &&
        (sameGoal ? (
          <ReviewChanges
            result={result}
            request={request}
            generation={generation.current}
            checking={checking}
            setChecking={setChecking}
          />
        ) : (
          <p role="status">{t('configReview.goalChanged')}</p>
        ))}
    </div>
  )
}

function ReviewChanges({
  result,
  request,
  generation,
  checking,
  setChecking,
}: {
  result: ConfigProposalResult
  request: AiTaskRequest
  generation: number
  checking: boolean
  setChecking: (state: boolean) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const form = useConfigStore()
  const yamlDirty = useConfigDraftStore(isYamlDirty)
  const { proposal, projection, impacted, observation } = result
  const [selection, setSelection] = useState<Set<number>>(new Set())
  const [message, setMessage] = useState('')
  const [staged, setStaged] = useState<{ undo: () => boolean }>()
  const pending = useRef<AbortController | null>(null)
  const [reviewed, setReviewed] = useState({ result, working: form.workingConfig })
  if (reviewed.result !== result || reviewed.working !== form.workingConfig) {
    setReviewed({ result, working: form.workingConfig })
    setSelection(new Set())
    if (reviewed.result !== result) {
      setMessage('')
      setStaged(undefined)
    }
  }
  useEffect(() => {
    return () => {
      pending.current?.abort()
      pending.current = null
      setChecking(false)
    }
  }, [setChecking])
  const target = reviewTarget(request)
  const { workingConfig, savedConfig } = form
  const receipt = receiptFor(form)
  const adopted = receipt?.proposal === result.proposal ? receipt : undefined
  const available = !!workingConfig && !!savedConfig && form.workingETag === form.savedETag
  const existing = useMemo(
    () => pendingPaths(savedConfig, workingConfig),
    [savedConfig, workingConfig],
  )
  const plans = useMemo(
    () =>
      reviewProposalChanges(workingConfig, proposal.target, proposal.changes, {
        source: projection,
        current: projection,
        saved: savedConfig,
      }),
    [workingConfig, savedConfig, proposal, projection],
  )
  const canStage =
    available &&
    target?.kind === proposal.target.kind &&
    target.name === proposal.target.name &&
    proposal.config_digest === projection.config_digest
  const stage = async () => {
    if (!canStage || pending.current || !selection.size) return
    const controller = new AbortController()
    pending.current = controller
    setChecking(true)
    setMessage('')
    try {
      const outcome = await stageReview(request, result, selection, generation, controller.signal)
      if (controller.signal.aborted) return
      setSelection(new Set())
      if (typeof outcome === 'string') setMessage(t(`configReview.${outcome}`))
      else setStaged(outcome)
    } catch {
      if (!controller.signal.aborted) setMessage(t('configReview.checkFailed'))
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setChecking(false)
      }
    }
  }
  return (
    <div className="space-y-3 border-t pt-3">
      <p className="text-xs text-muted-foreground">
        {t('configReview.source', { at: projection.captured_at, digest: projection.config_digest })}
      </p>
      {observation && (
        <p className="text-xs">
          {t('configReview.observed', { at: observation.captured_at })}{' '}
          <code>{JSON.stringify(observation.values)}</code>
        </p>
      )}
      {!proposal.changes.length && (
        <p role="status">
          {t(proposal.unknowns.length ? 'configReview.insufficient' : 'configReview.noChange')}
        </p>
      )}
      {!!proposal.changes.length && (
        <fieldset className="space-y-2 min-w-0" disabled={checking}>
          <legend className="font-semibold">{t('configReview.changes')}</legend>
          {!available && <p role="alert">{t('configReview.draftChanged')}</p>}
          {proposal.changes.map((change, index) => {
            const plan = plans[index]
            const conflict = plan.conflict
            const applied = adopted?.indexes.has(index)
            const hidden = !!conflict && !applied
            return (
              <div
                key={`${index}-${change.path}`}
                className="rounded-md border px-3 py-2 space-y-1"
              >
                <label htmlFor={`${id}-${index}`} className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    name="change"
                    id={`${id}-${index}`}
                    disabled={!canStage || !!conflict}
                    checked={selection.has(index) && !conflict}
                    onChange={(event) => {
                      const next = new Set(selection)
                      if (event.target.checked) next.add(index)
                      else next.delete(index)
                      setSelection(next)
                    }}
                  />
                  <span className="min-w-0">
                    {!conflict && <span className="block font-medium">{plan.identity}</span>}
                    <code className="block text-xs">{change.path}</code>
                  </span>
                </label>
                {applied ? (
                  <p className="text-xs">{t('configReview.added')}</p>
                ) : (
                  conflict && (
                    <p className="text-xs text-status-warning">{t(`configReview.${conflict}`)}</p>
                  )
                )}
                {!hidden && (
                  <>
                    <p className="font-mono">
                      {JSON.stringify(change.before)} → {JSON.stringify(change.after)}
                    </p>
                    <p className="text-xs">
                      {t('configReview.verify', { level: t(`configReview.${change.confidence}`) })}{' '}
                      {change.reason}
                    </p>
                  </>
                )}
              </div>
            )
          })}
        </fieldset>
      )}
      {impacted.length > 0 && (
        <section>
          <h3 className="font-semibold">{t('configReview.impact')}</h3>
          <p className="text-xs text-muted-foreground">{t('configReview.impactLimit')}</p>
          <ul className="list-disc ps-5 text-xs">
            {impacted.map((item) => (
              <li key={`${item.kind}:${item.name}`}>
                {t(`configReview.${item.kind}`)} · {item.name}
                {item.relation ? ` · ${t(`configReview.${item.relation}`)}` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!proposal.unknowns.length && (
        <section>
          <h3 className="font-semibold">{t('configReview.questions')}</h3>
          <ul className="list-disc ps-5">
            {proposal.unknowns.map((item, i) => (
              <li key={i}>
                {item.path}: {item.question}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!proposal.risks.length && (
        <section>
          <h3 className="font-semibold">{t('configReview.risks')}</h3>
          <ul className="list-disc ps-5">
            {proposal.risks.map((item, i) => (
              <li key={i}>
                {item.kind}: {item.detail}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!proposal.changes.length && (
        <>
          {form.dirty && !adopted && (
            <p>
              {t('configReview.existing')}: {existing.join(', ')}
            </p>
          )}
          {yamlDirty && <p>{t('configReview.separateYaml')}</p>}
          <Button
            type="button"
            className="h-auto py-2 whitespace-normal"
            disabled={
              checking ||
              !canStage ||
              !selection.size ||
              [...selection].some((i) => plans[i]?.conflict)
            }
            onClick={stage}
          >
            {t(checking ? 'configReview.checking' : 'configReview.stage', {
              count: selection.size,
            })}
          </Button>
        </>
      )}
      {message && (
        <p role="alert" className="text-destructive">
          {message}
        </p>
      )}
      {adopted && (
        <div className="rounded-md border bg-muted/30 p-3 space-y-2">
          <p role="status">{t('configReview.staged', { count: adopted.added.length })}</p>
          <Link
            className="block font-medium underline"
            state={{ configReview: adopted.id }}
            to={`/corec/${encodeURIComponent(request.instanceId)}/admin/config`}
          >
            {t('configReview.open')}
          </Link>
          {staged && (
            <Button
              type="button"
              variant="outline"
              disabled={checking}
              onClick={() => {
                if (!staged.undo()) setMessage(t('configReview.draftChanged'))
                else setMessage('')
              }}
            >
              {t('configReview.undo')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
