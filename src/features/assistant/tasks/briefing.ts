/** Optional interpretation of a fixed read-only handover, never a source of recorded actions. */
import { checkBriefingScope, collectBriefingEvidence } from '@/api/briefing'
import { type ChatTurn, type ProviderSendOptions, streamChat } from '@/features/assistant/provider'
import { REVIEW_PROMPT } from '@/features/assistant/tasks/reviewPrompt'
import { isAbortError } from '@/lib/abort'
import { taskDataCategories } from '@/lib/aiEgress'
import { reviewOptions, validateReview } from '@/lib/evidenceReview'
import type { AiTaskRequest } from '@/types/aiTask'
import type { AssistantMessage, AssistantProvider } from '@/types/assistant'
import type { BriefingResult, BriefingSnapshot } from '@/types/briefing'

const SYSTEM_PROMPT = `${REVIEW_PROMPT}
Select checks for shift handover. A clear is not proof of remediation.
An alert_active row is state at collection, not a window event. Its at is the last fire; lifecycle_count spans the active lifecycle, not this window. Object IDs are source-local. Do not join by label alone. Histories are bounded and REST reads are not atomic. Account for unavailable sources, sampling, omissions and uncertainty.`

interface BriefingOptions {
  signal: AbortSignal
  beforeSend?: ProviderSendOptions['beforeSend']
  snapshot?: BriefingSnapshot
}

export async function runBriefing(
  request: AiTaskRequest,
  provider: AssistantProvider | null | undefined,
  { signal, beforeSend, snapshot: existing }: BriefingOptions,
): Promise<BriefingResult> {
  signal.throwIfAborted()
  const snapshot = existing ?? (await collectBriefingEvidence(request, { signal }))
  const checkScope = () => {
    signal.throwIfAborted()
    const window = checkBriefingScope(request, snapshot.generation)
    if (window.since !== snapshot.window.since || window.until !== snapshot.window.until) {
      throw new Error('briefing window changed; collect a new snapshot')
    }
  }
  checkScope()
  if (!snapshot.evidence.length) return { snapshot, brief: null, skipped: 'no_observations' }
  if (request.evidenceOnly) return { snapshot, brief: null, skipped: 'evidence_only' }
  if (!provider?.model.trim() || !provider.baseUrl.trim()) {
    return { snapshot, brief: null, skipped: 'no_provider' }
  }

  const { window, captured_at, evidence, coverage, truncated, partial, complete } = snapshot
  const messages: AssistantMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        target: request.target,
        window,
        captured_at,
        evidence,
        review_options: reviewOptions(evidence),
        coverage,
        truncated,
        partial,
        complete,
      }),
    },
  ]
  const categories = taskDataCategories(request.kind)
  let response: ChatTurn
  try {
    response = await streamChat(provider, messages, [], () => {}, signal, {
      kind: request.kind,
      taskId: request.taskId,
      categories,
      beforeSend,
    })
  } catch (error) {
    checkScope()
    if (isAbortError(error)) throw error
    return { snapshot, brief: null, failure: 'model_request_failed' }
  }
  checkScope()
  try {
    if (response.toolCalls.length || response.content.length > 4096) {
      return { snapshot, brief: null, failure: 'invalid_model_output' }
    }
    const raw: unknown = JSON.parse(
      response.content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```\s*$/, ''),
    )
    return { snapshot, brief: validateReview(raw, evidence) }
  } catch {
    return { snapshot, brief: null, failure: 'invalid_model_output' }
  }
}
