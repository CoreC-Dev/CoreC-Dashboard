import { AlertTriangle, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { DiagnosisBody, ObservationList } from '@/components/ai/AiTaskResultBodies'
import { BriefingBody } from '@/components/ai/BriefingBody'
import { type ConfigProposalResult, ConfigReview } from '@/components/ai/ConfigReview'
import { DiagnosisFollowUp } from '@/components/ai/DiagnosisFollowUp'
import { ExternalConfirm } from '@/components/ai/ExternalConfirm'
import { RuleCasesBody } from '@/components/ai/RuleCasesBody'
import { useModelConsent } from '@/components/ai/useModelConsent'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { useAiTask } from '@/contexts/AiTaskContext'
import { isAbortError } from '@/lib/abort'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import type { AiTaskRequest } from '@/types/aiTask'
import type { BriefingResult } from '@/types/briefing'
import type { DiagnosisResult } from '@/types/diagnosis'
import type { RuleCasesOutcome } from '@/types/ruleCases'

interface AiTaskPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  request: AiTaskRequest
  title: string
}

export function AiTaskPanel(props: AiTaskPanelProps) {
  return <TaskView key={props.request.taskId} {...props} />
}

function TaskView({ open, onOpenChange, request, title }: AiTaskPanelProps) {
  const { t } = useTranslation()
  const { start, cancel } = useAiTask()
  const { pendingEgress, answerEgress, authorize } = useModelConsent()
  const { kind, taskId } = request
  const record = useAiTaskStore((s) => s.tasks[taskId])
  const [startError, setError] = useState<string | null>(null)
  const started = useRef(false)
  const observing = kind === 'diagnose' || kind === 'briefing'
  const stale = record?.state === 'stale'
  const busy = record?.state === 'running'
  const result = stale ? undefined : record?.result
  const observations = observing
    ? (result as DiagnosisResult | BriefingResult | undefined)
    : undefined
  const [previous, setPrevious] = useState<DiagnosisResult | BriefingResult>()
  const begin = useCallback(
    (next: AiTaskRequest, reuse = false) => {
      const provider = next.evidenceOnly ? undefined : (loadSelectedProvider() ?? undefined)
      if (!next.evidenceOnly && !provider) {
        setError(t('aiTask.noProvider'))
        return
      }
      started.current = true
      setError(null)
      void start(next, provider, authorize, reuse).catch((err: unknown) => {
        if (!isAbortError(err)) setError(err instanceof Error ? err.message : String(err))
      })
    },
    [authorize, start, t],
  )
  const refresh = () => {
    if (observations) setPrevious(observations)
    begin({ ...request, evidenceOnly: observing, createdAt: new Date().toISOString() })
  }
  useEffect(() => {
    if (!open || record || started.current || kind === 'config-proposal') return
    let active = true
    queueMicrotask(() => {
      if (active && !useAiTaskStore.getState().tasks[taskId])
        begin({ ...request, evidenceOnly: observing })
    })
    return () => {
      active = false
    }
  }, [begin, open, record, taskId, kind, request, observing])
  useEffect(() => {
    if (!open) return
    return () => cancel(taskId)
  }, [cancel, open, taskId])
  const error = startError ?? record?.error
  const diagnosis = kind === 'diagnose' ? (observations as DiagnosisResult | undefined) : undefined
  const canExplain = observations?.snapshot.evidence.length && !diagnosis?.missingTarget
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) cancel(taskId)
        onOpenChange(next)
      }}
    >
      <SheetContent side="right" className="w-full sm:w-[32rem] p-0 flex flex-col gap-0">
        <div className="px-4 py-3 pr-12 border-b [overflow-wrap:anywhere]">
          <SheetTitle className="text-base">{title}</SheetTitle>
          <p className="sr-only">{t('aiTask.description')}</p>
        </div>
        {pendingEgress && (
          <div className="p-3 max-h-[52dvh] overflow-y-auto shrink-0">
            <ExternalConfirm
              {...pendingEgress}
              target={`${pendingEgress.target} · ${request.target.kind}: ${request.target.name}${request.window ? ` · ${request.window.since} → ${request.window.until}` : ''}`}
              onApprove={answerEgress}
              onCancel={() => answerEgress(false)}
            />
          </div>
        )}
        <ScrollArea className="flex-1 min-h-0">
          <div className="p-4 space-y-4 [overflow-wrap:anywhere]">
            {error && (
              <div className="text-sm text-destructive flex flex-wrap items-start gap-2">
                <AlertTriangle className="size-4" />
                <span role="alert">{error}</span>
                {!loadSelectedProvider() && (
                  <Link className="underline" to="/settings">
                    {t('assistant.settingsLink')}
                  </Link>
                )}
              </div>
            )}
            {busy && (
              <div className="flex items-center gap-2 text-sm">
                <Loader2 className="size-4 animate-spin" />
                <span role="status">
                  {t(record.request.evidenceOnly ? 'aiTask.collecting' : 'aiTask.running')}
                </span>
                <Button variant="outline" size="sm" onClick={() => cancel(taskId)}>
                  {t('common.cancel')}
                </Button>
              </div>
            )}
            {record?.state === 'cancelled' && (
              <p role="status" className="text-sm">
                {t('aiTask.cancelled')}
              </p>
            )}
            {stale && <p role="alert">{t('aiTask.stale')}</p>}
            {!stale && !busy && observing && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={refresh}>
                  {t('aiTask.refreshEvidence')}
                </Button>
                {canExplain ? (
                  <Button
                    size="sm"
                    className="h-auto min-h-9 whitespace-normal"
                    onClick={() => begin({ ...request, evidenceOnly: false }, true)}
                  >
                    {t(observations?.failure ? 'aiTask.retryModel' : 'aiTask.interpret')}
                  </Button>
                ) : null}
              </div>
            )}
            {!stale && previous && (
              <details className="text-xs space-y-2 rounded-lg bg-muted p-3">
                <summary className="cursor-pointer">
                  {t('aiTask.previous')} · {previous.snapshot.captured_at}
                </summary>
                {'brief' in previous ? (
                  <BriefingBody result={{ ...previous, brief: null }} />
                ) : (
                  <ObservationList result={previous} />
                )}
              </details>
            )}
            {diagnosis && <DiagnosisBody result={diagnosis} answers={record?.answers ?? []} />}
            {kind === 'briefing' && result != null && (
              <BriefingBody result={result as BriefingResult} />
            )}
            {kind === 'config-proposal' && !stale && (
              <ConfigReview
                request={request}
                result={record?.state === 'done' ? (result as ConfigProposalResult) : null}
                run={begin}
                busy={busy}
              />
            )}
            {kind === 'rule-cases' && result != null && (
              <RuleCasesBody key={taskId} result={result as RuleCasesOutcome} />
            )}
            {kind === 'rule-cases' && !busy && !stale && !result && (
              <Button variant="outline" size="sm" onClick={refresh}>
                {t('common.retry')}
              </Button>
            )}
          </div>
        </ScrollArea>
        {diagnosis?.diagnosis && record?.state === 'done' && (
          <DiagnosisFollowUp record={record} onRefresh={refresh} authorizeEgress={authorize} />
        )}
      </SheetContent>
    </Sheet>
  )
}
