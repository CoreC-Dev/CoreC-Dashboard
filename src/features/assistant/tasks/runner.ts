/**
 * features/assistant/tasks/runner.ts — the single entry point App injects into
 * AiTaskProvider.
 *
 * The provider setting is read once per task: a task is pinned to the instance,
 * and the model endpoint is whatever the operator selected when they started
 * it. Kinds without a runner fail loudly rather than pretending to work.
 */
import type { AiTaskFollower, AiTaskRunner } from '@/contexts/AiTaskContext'
import { runBriefing } from '@/features/assistant/tasks/briefing'
import { runConfigProposal } from '@/features/assistant/tasks/configProposal'
import { runDiagnosis, runFollowUp } from '@/features/assistant/tasks/diagnosis'
import { runRuleCases } from '@/features/assistant/tasks/ruleCases'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import type { AssistantProvider } from '@/types/assistant'
import type { DiagnosisResult } from '@/types/diagnosis'

function selectedProvider(): AssistantProvider {
  const provider = loadSelectedProvider()
  if (!provider) throw new Error('no model provider is configured')
  return provider
}

export const runAiTask: AiTaskRunner = async (
  request,
  { signal, provider: approvedProvider, beforeSend, snapshot, briefingSnapshot },
) => {
  const provider = request.evidenceOnly
    ? undefined
    : (approvedProvider ?? loadSelectedProvider() ?? undefined)

  switch (request.kind) {
    case 'diagnose':
      return runDiagnosis(request, provider, { signal, beforeSend, snapshot })
    case 'config-proposal':
      return runConfigProposal(request, provider ?? selectedProvider(), { signal, beforeSend })
    case 'rule-cases':
      return runRuleCases(request, provider ?? selectedProvider(), { signal, beforeSend })
    case 'briefing':
      return runBriefing(request, provider, { signal, beforeSend, snapshot: briefingSnapshot })
    default:
      throw new Error(`task kind "${request.kind}" has no runner`)
  }
}

/** Answers one follow-up against the task's own snapshot and result. */
export const answerAiTaskFollowUp: AiTaskFollower = async (
  task,
  question,
  { signal, provider: pinnedProvider, beforeSend },
) => {
  const provider = pinnedProvider ?? selectedProvider()
  if (task.request.kind !== 'diagnose' || !task.result) {
    throw new Error(`task kind "${task.request.kind}" has no follow-up runner`)
  }
  return runFollowUp(
    { request: task.request, result: task.result as DiagnosisResult, answers: task.answers },
    question,
    provider,
    { signal, beforeSend },
  )
}
