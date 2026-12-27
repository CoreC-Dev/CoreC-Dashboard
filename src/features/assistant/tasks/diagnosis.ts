/** Read a bounded snapshot first. The model can only prioritize supported checks on that snapshot. */
import { getDiagnosticsSnapshot } from '@/api/endpoints'
import { DELIVERY_GUIDANCE } from '@/features/assistant/delivery'
import type { ProviderSendOptions } from '@/features/assistant/provider'
import { streamChat } from '@/features/assistant/provider'
import { REVIEW_PROMPT } from '@/features/assistant/tasks/reviewPrompt'
import { isAbortError } from '@/lib/abort'
import { taskDataCategories } from '@/lib/aiEgress'
import { reviewOptions, validateReview } from '@/lib/evidenceReview'
import type { AiTaskAnswer, AiTaskRequest } from '@/types/aiTask'
import type { AssistantProvider } from '@/types/assistant'
import type { Diagnosis, DiagnosisResult } from '@/types/diagnosis'
import type { DiagnosticsEvidence, DiagnosticsSnapshot } from '@/types/diagnostics'

export type { Diagnosis, DiagnosisResult } from '@/types/diagnosis'

const MAX_PROMPT_CHARS = 96_000
const SYSTEM_PROMPT = `${REVIEW_PROMPT}
Review a diagnostic snapshot for the supplied target at captured_at, not a live reading. Respect target, related and instance scope. A paused schedule and a working connection may coexist. Check quality and sample time before interpreting a measurement.
${DELIVERY_GUIDANCE}`

interface ReviewOptions {
  signal: AbortSignal
  beforeSend?: ProviderSendOptions['beforeSend']
}

function matchesTarget(request: AiTaskRequest, item: DiagnosticsEvidence) {
  const { kind, name } = request.target
  if (item.truncated || (item.scope && item.scope !== 'target')) return false
  if (kind === 'driver' || kind === 'transport') {
    return item.kind === `${kind}_status` && item.subject === name
  }
  if (kind === 'tag') return item.kind === 'tag_value' && item.values.tag === name
  return false
}

export async function runDiagnosis(
  request: AiTaskRequest,
  provider: AssistantProvider | undefined,
  options: ReviewOptions & { snapshot?: DiagnosticsSnapshot },
): Promise<DiagnosisResult> {
  options.signal.throwIfAborted()
  const snapshot =
    options.snapshot ??
    (await getDiagnosticsSnapshot({
      ...(request.target.kind === 'driver' ? { driver: request.target.name } : {}),
      ...(request.target.kind === 'transport' ? { transport: request.target.name } : {}),
      ...(request.target.kind === 'tag' ? { tag: request.target.name } : {}),
      ...(request.window ? { since: request.window.since, until: request.window.until } : {}),
    }))
  options.signal.throwIfAborted()
  const available = snapshot.evidence.some((item) => matchesTarget(request, item))
  if (!available || request.evidenceOnly || !provider) {
    return { diagnosis: null, snapshot, ...(!available ? { missingTarget: true } : {}) }
  }
  const sent = budgetSnapshot(snapshot, request)
  const base = { snapshot, sentEvidenceCount: sent.evidence.length }
  if (!sent.evidence.some((item) => matchesTarget(request, item))) {
    return { ...base, diagnosis: null, failure: 'invalid_model_output' }
  }
  try {
    const diagnosis = await reviewSnapshot(provider, request, options, sent)
    return diagnosis
      ? { ...base, diagnosis }
      : { ...base, diagnosis: null, failure: 'invalid_model_output' }
  } catch (error) {
    if (options.signal.aborted || isAbortError(error)) throw error
    return { ...base, diagnosis: null, failure: 'model_request_failed' }
  }
}

/** Follow-ups select evidence again; neither the question nor the model can supply a new reading. */
export async function runFollowUp(
  task: {
    request: AiTaskRequest
    result: DiagnosisResult
    answers?: Pick<AiTaskAnswer, 'question' | 'answer'>[]
  },
  question: string,
  provider: AssistantProvider,
  options: ReviewOptions,
): Promise<Diagnosis> {
  const { request, result, answers } = task
  const snapshot = budgetSnapshot(result.snapshot, request)
  if (!result.diagnosis || !snapshot.evidence.some((item) => matchesTarget(request, item))) {
    throw new Error('No validated diagnosis for this target')
  }
  const answer = await reviewSnapshot(provider, request, options, snapshot, {
    question,
    diagnosis: result.diagnosis,
    recent_answers: (answers ?? []).slice(-2).map(({ question, answer }) => ({ question, answer })),
  })
  if (!answer) throw new Error('Invalid evidence selection')
  return answer
}

async function reviewSnapshot(
  provider: AssistantProvider,
  request: AiTaskRequest,
  { signal, beforeSend }: ReviewOptions,
  snapshot: DiagnosticsSnapshot,
  followUp?: {
    question: string
    diagnosis: Diagnosis
    recent_answers: Pick<AiTaskAnswer, 'question' | 'answer'>[]
  },
): Promise<Diagnosis | null> {
  const kind = followUp ? 'diagnose-follow-up' : 'diagnose'
  const categories = [
    ...new Set([
      ...taskDataCategories(kind),
      ...snapshot.evidence.map((item) => item.kind),
      ...(followUp?.recent_answers.length ? ['recent_answers'] : []),
    ]),
  ]
  const content = JSON.stringify({
    target: request.target,
    window: snapshot.window ?? null,
    captured_at: snapshot.captured_at,
    evidence: snapshot.evidence,
    review_options: reviewOptions(snapshot.evidence),
    unavailable: snapshot.unavailable,
    truncated: snapshot.truncated,
    tag_values_complete: snapshot.tag_values_complete,
    truncated_reasons: snapshot.truncated_reasons,
    ...followUp,
  })
  const turn = await streamChat(
    provider,
    [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content },
    ],
    [],
    () => {},
    signal,
    { beforeSend, categories, taskId: request.taskId, kind },
  )
  signal.throwIfAborted()
  if (turn.toolCalls.length || turn.content.length > 4096) return null
  try {
    const raw: unknown = JSON.parse(
      turn.content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```$/, ''),
    )
    return validateReview(raw, snapshot.evidence)
  } catch {
    return null
  }
}

function budgetSnapshot(
  snapshot: DiagnosticsSnapshot,
  request: AiTaskRequest,
): DiagnosticsSnapshot {
  const priority = [
    'engine_stats',
    'driver_status',
    'transport_status',
    'scheduler_health',
    'tag_value',
    'alerts',
    'dead_letters',
    'write_history',
  ]
  const rank = (item: DiagnosticsEvidence) => {
    if (matchesTarget(request, item)) return -1
    const index = priority.indexOf(item.kind)
    return index < 0 ? priority.length : index
  }
  const ranked = [...snapshot.evidence].sort((a, b) => rank(a) - rank(b))
  const kept: DiagnosticsEvidence[] = []
  let used = JSON.stringify({ ...snapshot, evidence: [] }).length
  for (const item of ranked) {
    const len = JSON.stringify(item).length + JSON.stringify(reviewOptions([item])).length + 1
    if (used + len > MAX_PROMPT_CHARS) continue
    kept.push(item)
    used += len
  }
  if (kept.length === snapshot.evidence.length) return snapshot
  return {
    ...snapshot,
    evidence: kept,
    tag_values_complete: false,
    truncated: true,
    truncated_note: `evidence trimmed to ${kept.length} of ${snapshot.evidence.length} items for the prompt budget`,
  }
}
