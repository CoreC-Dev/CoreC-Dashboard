/**
 * components/ai/AiTaskPanel.tsx — the task result surface.
 *
 * A task is not a conversation: the panel shows one structured answer with
 * cited evidence, then allows a small number of follow-ups about that answer.
 * The egress step runs before the request: an external model endpoint is only
 * used after the operator has seen which host will receive what.
 */
import { AlertTriangle, Loader2, Send, ShieldAlert } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { EvidenceCard } from '@/components/ai/EvidenceCard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { useAiTask } from '@/contexts/AiTaskContext'
import { allowHost, classifyEndpoint, isHostAllowed, loadEgressLog } from '@/lib/aiEgress'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import type { AiTaskRequest } from '@/types/aiTask'
import { MAX_FOLLOW_UPS } from '@/types/aiTask'
import type { DiagnosisResult } from '@/types/diagnosis'

interface AiTaskPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  request: AiTaskRequest
  title: string
}

export const AiTaskPanel: React.FC<AiTaskPanelProps> = ({ open, onOpenChange, request, title }) => {
  const { t } = useTranslation()
  const { start, ask } = useAiTask()
  const record = useAiTaskStore((s) => s.tasks[request.taskId])
  const [question, setQuestion] = useState('')
  const [pendingHost, setPendingHost] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)

  const provider = useMemo(() => loadSelectedProvider(), [])
  const startedFor = useRef<string | null>(null)

  // Start once per opening. The external-endpoint confirmation holds the task
  // back until the operator has approved the destination.
  useEffect(() => {
    if (!open) return
    if (startedFor.current === request.taskId) return
    if (record) return
    if (!provider) {
      setStartError(t('aiTask.noProvider'))
      return
    }
    const { host, external } = classifyEndpoint(provider.baseUrl)
    if (external && !isHostAllowed(host)) {
      setPendingHost(host)
      return
    }
    startedFor.current = request.taskId
    setStartError(null)
    void start(request).catch((err: unknown) => {
      setStartError(err instanceof Error ? err.message : String(err))
    })
  }, [open, request, record, provider, start, t])

  const approveHost = useCallback(() => {
    if (pendingHost) allowHost(pendingHost)
    setPendingHost(null)
    startedFor.current = request.taskId
    void start(request).catch((err: unknown) => {
      setStartError(err instanceof Error ? err.message : String(err))
    })
  }, [pendingHost, request, start])

  const result = record?.state === 'done' ? (record.result as DiagnosisResult) : null
  const followUpsLeft = MAX_FOLLOW_UPS - (record?.followUps ?? 0)

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:w-[32rem] p-0 flex flex-col">
        <div className="px-4 py-3 border-b">
          <SheetTitle className="text-base">{title}</SheetTitle>
          <p className="sr-only">{t('aiTask.description')}</p>
        </div>

        <ScrollArea className="flex-1 min-h-0">
          <div className="p-4 space-y-4">
            {pendingHost ? (
              <ExternalConfirm
                host={pendingHost}
                onApprove={approveHost}
                onCancel={() => onOpenChange(false)}
              />
            ) : null}

            {startError ? (
              <div className="flex items-start gap-2 text-sm text-destructive">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{startError}</span>
              </div>
            ) : null}

            {record?.state === 'running' ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="w-4 h-4 animate-spin" />
                {t('aiTask.running')}
              </div>
            ) : null}

            {record?.state === 'error' ? (
              <div className="flex items-start gap-2 text-sm text-destructive">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{record.error}</span>
              </div>
            ) : null}

            {record?.state === 'cancelled' ? (
              <p className="text-sm text-muted-foreground">{t('aiTask.cancelled')}</p>
            ) : null}

            {record?.state === 'stale' ? (
              <div className="flex items-start gap-2 text-sm text-amber-600">
                <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{t('aiTask.stale')}</span>
              </div>
            ) : null}

            {result ? <DiagnosisBody result={result} answers={record?.answers ?? []} /> : null}
          </div>
        </ScrollArea>

        {result && record?.state === 'done' ? (
          <div className="border-t p-3 space-y-2">
            <div className="flex gap-2">
              <Input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder={
                  followUpsLeft > 0
                    ? t('aiTask.followUpPlaceholder')
                    : t('aiTask.followUpExhausted')
                }
                disabled={followUpsLeft <= 0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && followUpsLeft > 0 && question.trim()) {
                    void ask(request.taskId, question)
                    setQuestion('')
                  }
                }}
              />
              <Button
                size="sm"
                disabled={followUpsLeft <= 0 || !question.trim()}
                onClick={() => {
                  void ask(request.taskId, question)
                  setQuestion('')
                }}
              >
                <Send className="w-4 h-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t('aiTask.followUpLeft', { count: followUpsLeft })}
            </p>
            {record?.answers && record.answers.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('aiTask.egressNote')} · {loadEgressLog()[0]?.host ?? ''}
              </p>
            ) : null}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

/** The confirmation that stands between an external endpoint and the evidence. */
const ExternalConfirm: React.FC<{
  host: string
  onApprove: () => void
  onCancel: () => void
}> = ({ host, onApprove, onCancel }) => {
  const { t } = useTranslation()
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2 text-sm">
      <div className="flex items-center gap-2 font-medium text-amber-900">
        <ShieldAlert className="w-4 h-4" />
        {t('aiTask.egressTitle')}
      </div>
      <p className="text-amber-900/90">{t('aiTask.egressBody', { host })}</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={onApprove}>
          {t('aiTask.egressAllow')}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          {t('aiTask.egressCancel')}
        </Button>
      </div>
    </div>
  )
}

const DiagnosisBody: React.FC<{
  result: DiagnosisResult
  answers: { question: string; answer: string }[]
}> = ({ result, answers }) => {
  const { t } = useTranslation()
  const { diagnosis, snapshot, unsupportedFacts } = result
  const evidenceById = new Map(snapshot.evidence.map((e) => [e.id, e]))

  return (
    <div className="space-y-5 text-sm">
      <p className="font-medium leading-relaxed">{diagnosis.summary}</p>

      {unsupportedFacts > 0 ? (
        <p className="text-xs text-amber-700">
          {t('aiTask.unsupportedFacts', { count: unsupportedFacts })}
        </p>
      ) : null}

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.facts')}
        </h3>
        <ul className="space-y-2">
          {diagnosis.facts.map((fact) => (
            <li key={fact.statement} className="rounded-md border p-2">
              <p>{fact.statement}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {fact.evidence_ids.map((id) => {
                  const ev = evidenceById.get(id)
                  return ev ? <EvidenceCard key={id} evidence={ev} /> : null
                })}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.hypotheses')}
        </h3>
        <ul className="space-y-2">
          {diagnosis.hypotheses.map((h) => (
            <li key={h.cause} className="rounded-md border p-2">
              <div className="flex items-center gap-2">
                <span>{h.cause}</span>
                <Badge variant={h.confidence === 'high' ? 'default' : 'secondary'}>
                  {t(`aiTask.confidence.${h.confidence}`)}
                </Badge>
              </div>
              {h.supporting.length > 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('aiTask.supporting')}: {h.supporting.join(' ')}
                </p>
              ) : null}
              {h.contradicting.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('aiTask.contradicting')}: {h.contradicting.join(' ')}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.missingEvidence')}
        </h3>
        <ul className="space-y-1">
          {diagnosis.missing_evidence.map((m) => (
            <li key={m.what} className="text-xs">
              <span className="font-medium">{m.what}</span> — {m.why_needed}{' '}
              <span className="text-muted-foreground">({m.how_to_get})</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.nextSteps')}
        </h3>
        <ol className="list-decimal list-inside space-y-1">
          {diagnosis.next_steps.map((s) => (
            <li key={s.action}>
              {s.action} <span className="text-muted-foreground">({s.where})</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-1 text-xs text-muted-foreground border-t pt-2">
        <div>
          {t('aiTask.capturedAt', { at: snapshot.captured_at })}
          {snapshot.window
            ? ` · ${t('aiTask.window', { since: snapshot.window.since ?? '—', until: snapshot.window.until ?? '—' })}`
            : ''}
        </div>
        {snapshot.truncated ? <div>{snapshot.truncated_note ?? t('aiTask.truncated')}</div> : null}
        {snapshot.unavailable.length > 0 ? (
          <div>
            {t('aiTask.unavailable', { kinds: snapshot.unavailable.map((u) => u.kind).join(', ') })}
          </div>
        ) : null}
        <div>{t('aiTask.evidenceCount', { count: snapshot.evidence.length })}</div>
      </section>

      {answers.length > 0 ? (
        <section className="space-y-2 border-t pt-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('aiTask.followUps')}
          </h3>
          {answers.map((a) => (
            <div key={a.question} className="text-xs">
              <p className="font-medium">{a.question}</p>
              <p className="text-muted-foreground">{a.answer}</p>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  )
}
