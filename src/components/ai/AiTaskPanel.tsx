/**
 * components/ai/AiTaskPanel.tsx — the task result surface.
 *
 * A task is not a conversation: the panel shows one structured answer with
 * cited evidence, then allows a small number of follow-ups about that answer.
 * The egress step runs before the request: an external model endpoint is only
 * used after the operator has seen which host will receive what.
 */
import { AlertTriangle, Loader2, ShieldAlert } from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getActiveConnection } from '@/api/activeConnection'
import { getConfigProjection } from '@/api/endpoints'
import {
  type ConfigProposalResult,
  DiagnosisBody,
  ProposalBody,
  RuleCasesBody,
} from '@/components/ai/AiTaskResultBodies'
import { BriefingBody } from '@/components/ai/BriefingBody'
import { DiagnosisFollowUp } from '@/components/ai/DiagnosisFollowUp'
import { ExternalConfirm } from '@/components/ai/ExternalConfirm'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import type { AiTaskEgressRequest } from '@/contexts/AiTaskContext'
import { useAiTask } from '@/contexts/AiTaskContext'
import { allowHost, isHostAllowed, taskDataCategories } from '@/lib/aiEgress'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import { useConfigStore } from '@/stores/configStore'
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
export const AiTaskPanel: React.FC<AiTaskPanelProps> = ({ open, onOpenChange, request, title }) => {
  const { t } = useTranslation()
  const { start, cancel } = useAiTask()
  const record = useAiTaskStore((s) => s.tasks[request.taskId])
  const [pendingEgress, setPendingEgress] = useState<{
    host: string
    bytes: number
    kind: string
    resolve: () => void
    reject: (error: Error) => void
  } | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const [stageMessage, setStageMessage] = useState<string | null>(null)

  const startedFor = useRef<string | null>(null)

  const authorizeEgress = useCallback(async (info: AiTaskEgressRequest, signal: AbortSignal) => {
    if (!info.external || isHostAllowed(info.host)) return
    signal.throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        setPendingEgress(null)
        reject(new DOMException('External request cancelled', 'AbortError'))
      }
      signal.addEventListener('abort', abort, { once: true })
      setPendingEgress({
        host: info.host,
        bytes: info.requestBytes,
        kind: info.kind,
        resolve: () => {
          signal.removeEventListener('abort', abort)
          resolve()
        },
        reject: (error) => {
          signal.removeEventListener('abort', abort)
          reject(error)
        },
      })
    })
  }, [])

  const begin = useCallback(() => {
    const provider = loadSelectedProvider()
    if (!provider) {
      setStartError(t('aiTask.noProvider'))
      return
    }
    startedFor.current = request.taskId
    setStartError(null)
    void start(request, provider, authorizeEgress).catch((err: unknown) => {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setStartError(err instanceof Error ? err.message : String(err))
      }
    })
  }, [request, start, authorizeEgress, t])

  useEffect(() => {
    if (!open || record || startedFor.current === request.taskId) return
    begin()
  }, [open, request.taskId, record, begin])

  useEffect(() => {
    if (!open) return
    return () => cancel(request.taskId)
  }, [open, request.taskId, cancel])

  const approveHost = useCallback(() => {
    if (!pendingEgress) return
    try {
      allowHost(pendingEgress.host)
      pendingEgress.resolve()
    } catch (error) {
      pendingEgress.reject(error instanceof Error ? error : new Error(String(error)))
    }
    setPendingEgress(null)
  }, [pendingEgress])

  const cancelEgress = useCallback(() => {
    pendingEgress?.reject(new DOMException('External request cancelled', 'AbortError'))
    setPendingEgress(null)
    cancel(request.taskId)
    onOpenChange(false)
  }, [pendingEgress, cancel, request.taskId, onOpenChange])

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        pendingEgress?.reject(new DOMException('Panel closed', 'AbortError'))
        setPendingEgress(null)
        cancel(request.taskId)
      }
      onOpenChange(nextOpen)
    },
    [pendingEgress, cancel, request.taskId, onOpenChange],
  )

  const result = record?.state === 'done' ? record.result : null

  const stageProposal = useCallback(
    async (
      value: ConfigProposalResult,
      selectedChanges: ConfigProposalResult['proposal']['changes'],
    ) => {
      setStageMessage(null)
      try {
        const scope =
          request.target.kind === 'driver'
            ? 'drivers'
            : request.target.kind === 'transport'
              ? 'transports'
              : request.target.kind === 'rule'
                ? 'rules'
                : 'global'
        const current = await getConfigProjection({
          scope,
          ...(request.target.kind === 'driver' ? { name: request.target.name } : {}),
        })
        if (current.config_digest !== value.projection.config_digest) {
          throw new Error(t('aiTask.proposalStale'))
        }
        const active = getActiveConnection()
        const latest = useAiTaskStore.getState().tasks[request.taskId]
        if (
          active?.instanceId !== request.instanceId ||
          active.baseUrl !== request.connectionId ||
          latest?.state !== 'done' ||
          latest.result !== value
        ) {
          throw new Error(t('aiTask.stale'))
        }
        const kind = request.target.kind
        if (kind !== 'driver' && kind !== 'transport' && kind !== 'rule' && kind !== 'config') {
          throw new Error(t('aiTask.proposalNotStaged'))
        }
        const expectedTarget =
          kind === 'config'
            ? { kind: 'global' as const, name: 'global' }
            : { kind, name: request.target.name }
        if (selectedChanges.length === 0) throw new Error(t('aiTask.proposalNoSelection'))
        const outcome = useConfigStore
          .getState()
          .stageProposal({ ...value.proposal, changes: selectedChanges }, expectedTarget)
        if (!outcome) throw new Error(t('aiTask.proposalNotStaged'))
        setStageMessage(
          t('aiTask.proposalStaged', { count: outcome.applied, skipped: outcome.skipped.length }),
        )
      } catch (error) {
        setStageMessage(error instanceof Error ? error.message : String(error))
      }
    },
    [request, t],
  )

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetContent side="right" className="w-full sm:w-[32rem] p-0 flex flex-col">
        <div className="px-4 py-3 border-b">
          <SheetTitle className="text-base">{title}</SheetTitle>
          <p className="sr-only">{t('aiTask.description')}</p>
        </div>

        <ScrollArea className="flex-1 min-h-0">
          <div className="p-4 space-y-4">
            {pendingEgress ? (
              <ExternalConfirm
                host={pendingEgress.host}
                bytes={pendingEgress.bytes}
                categories={taskDataCategories(pendingEgress.kind)}
                onApprove={approveHost}
                onCancel={cancelEgress}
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
                <Button size="sm" variant="outline" onClick={() => cancel(request.taskId)}>
                  {t('common.cancel')}
                </Button>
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
            {result && request.kind === 'diagnose' ? (
              <DiagnosisBody result={result as DiagnosisResult} answers={record?.answers ?? []} />
            ) : null}
            {result && request.kind === 'config-proposal' ? (
              <ProposalBody
                key={request.taskId}
                result={result as ConfigProposalResult}
                onStage={(selected) => void stageProposal(result as ConfigProposalResult, selected)}
                stageMessage={stageMessage}
              />
            ) : null}
            {result && request.kind === 'rule-cases' ? (
              <RuleCasesBody result={result as RuleCasesOutcome} />
            ) : null}
            {result && request.kind === 'briefing' ? (
              <BriefingBody result={result as BriefingResult} />
            ) : null}
          </div>
        </ScrollArea>

        {result &&
        request.kind === 'diagnose' &&
        (result as DiagnosisResult).diagnosis &&
        record?.state === 'done' ? (
          <DiagnosisFollowUp record={record} onRefresh={begin} />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
