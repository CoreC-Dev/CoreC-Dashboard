/**
 * features/assistant/tasks/runner.ts — the single entry point App injects into
 * AiTaskProvider.
 *
 * The provider setting is read once per task: a task is pinned to the instance,
 * and the model endpoint is whatever the operator selected when they started
 * it. Kinds without a runner fail loudly rather than pretending to work.
 */
import type { AiTaskFollower, AiTaskRunner } from '@/contexts/AiTaskContext'
import { runConfigProposal } from '@/features/assistant/tasks/configProposal'
import { runDiagnosis, runFollowUp } from '@/features/assistant/tasks/diagnosis'
import { loadSelectedProvider } from '@/lib/assistantStorage'
import type { DiagnosisResult } from '@/types/diagnosis'

export const runAiTask: AiTaskRunner = async (request, { signal }) => {
  const provider = loadSelectedProvider()
  if (!provider) throw new Error('no model provider is configured')

  switch (request.kind) {
    case 'diagnose':
      return runDiagnosis(request, provider, { signal })
    case 'config-proposal':
      return runConfigProposal(request, provider, { signal })
    default:
      throw new Error(`task kind "${request.kind}" has no runner`)
  }
}

/** Answers one follow-up against the task's own snapshot and result. */
export const answerAiTaskFollowUp: AiTaskFollower = async (task, question, { signal }) => {
  const provider = loadSelectedProvider()
  if (!provider) throw new Error('no model provider is configured')
  if (task.request.kind !== 'diagnose' || !task.result) {
    throw new Error(`task kind "${task.request.kind}" has no follow-up runner`)
  }
  return runFollowUp(
    { request: task.request, result: task.result as DiagnosisResult },
    question,
    provider,
    { signal },
  )
}
