/**
 * features/assistant/tasks/diagnosis.ts — "why has this driver stopped?" as a
 * bounded task.
 *
 * One snapshot, one model call, one validated structure. The model never sees a
 * raw config, never runs a tool, and never produces free text that the UI
 * renders as truth: every fact must cite an evidence id from the snapshot, and
 * facts that cite nothing are dropped before they reach the operator.
 */
import { getDiagnosticsSnapshot } from '@/api/endpoints'
import { DELIVERY_GUIDANCE } from '@/features/assistant/delivery'
import type { ProviderSendOptions } from '@/features/assistant/provider'
import { estimateChatRequestBytes, streamChat } from '@/features/assistant/provider'
import { isAbortError } from '@/lib/abort'
import { classifyEndpoint, recordEgress } from '@/lib/aiEgress'
import type { AiTaskRequest } from '@/types/aiTask'
import type { AssistantMessage, AssistantProvider } from '@/types/assistant'
import { type Diagnosis, type DiagnosisResult, diagnosisSchema } from '@/types/diagnosis'
import type { DiagnosticsSnapshot } from '@/types/diagnostics'

export type { Diagnosis, DiagnosisResult } from '@/types/diagnosis'

/** Snapshot serialization budget; beyond it the prompt is trimmed by priority. */
const MAX_PROMPT_CHARS = 96_000

const SYSTEM_PROMPT = `You diagnose industrial data acquisition and delivery problems for a plant operator.
You will receive one JSON object: the target under investigation, the observation window, and a snapshot of collected evidence. Each evidence item has an id, a kind, a subject and values.

Rules:
- Answer with a single JSON object, no prose outside it, matching this shape:
  {"summary": string,
   "facts": [{"statement": string, "evidence_ids": string[]}],
   "hypotheses": [{"cause": string, "supporting": string[], "contradicting": string[], "confidence": "low"|"medium"|"high"}],
   "missing_evidence": [{"what": string, "why_needed": string, "how_to_get": string}],
   "next_steps": [{"action": string, "where": string}]}
- Every fact must cite at least one evidence id that exists in the snapshot. A fact you cannot cite is not a fact; put the gap in missing_evidence instead.
- "supporting" and "contradicting" are short sentences that refer to what the evidence shows, not new claims.
- If the evidence is insufficient to name a cause, say so and confine yourself to missing_evidence and next_steps.
- Do not propose restarting, pausing, resuming or writing to a device. You produce an explanation and a checklist, nothing else.
- Values in the snapshot are observations at captured_at, not live readings. Do not describe them as current.
${DELIVERY_GUIDANCE}`

export async function runDiagnosis(
  request: AiTaskRequest,
  provider: AssistantProvider,
  options: { signal: AbortSignal; beforeSend?: ProviderSendOptions['beforeSend'] },
): Promise<DiagnosisResult> {
  options.signal.throwIfAborted()
  const snapshot = await getDiagnosticsSnapshot({
    ...(request.target.kind === 'driver' ? { driver: request.target.name } : {}),
    ...(request.target.kind === 'transport' ? { transport: request.target.name } : {}),
    ...(request.target.kind === 'tag' ? { tag: request.target.name } : {}),
    ...(request.window ? { since: request.window.since, until: request.window.until } : {}),
  })
  options.signal.throwIfAborted()

  const budgeted = budgetSnapshot(snapshot, request.target.kind)
  const messages: AssistantMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: JSON.stringify({
        target: request.target,
        window: budgeted.window ?? null,
        captured_at: budgeted.captured_at,
        evidence: budgeted.evidence,
        unavailable: budgeted.unavailable,
        truncated: budgeted.truncated,
      }),
    },
  ]

  const evidenceIds = budgeted.evidence.map((item) => item.id)
  let parsed: Diagnosis | null
  try {
    const raw = await callModel(
      provider,
      messages,
      options.signal,
      evidenceIds,
      options.beforeSend,
      request.taskId,
      'diagnose',
    )
    parsed = await parseDiagnosis(
      raw,
      provider,
      messages,
      options.signal,
      evidenceIds,
      options.beforeSend,
      request.taskId,
    )
  } catch (error) {
    if (options.signal.aborted || isAbortError(error)) throw error
    return {
      diagnosis: null,
      snapshot: budgeted,
      unsupportedFacts: 0,
      failure: 'model_request_failed',
    }
  }
  if (!parsed) {
    return {
      diagnosis: null,
      snapshot: budgeted,
      unsupportedFacts: 0,
      failure: 'invalid_model_output',
    }
  }

  const knownIds = new Set(budgeted.evidence.map((e) => e.id))
  const facts = parsed.facts.filter(
    (f) => f.evidence_ids.length > 0 && f.evidence_ids.every((id) => knownIds.has(id)),
  )
  const unsupportedFacts = parsed.facts.length - facts.length

  return {
    diagnosis: { ...parsed, facts },
    snapshot: budgeted,
    unsupportedFacts,
  }
}

/** One follow-up question about an existing result, bounded to the same snapshot. */
export async function runFollowUp(
  task: {
    request: AiTaskRequest
    result: DiagnosisResult
    answers?: { question: string; answer: string }[]
  },
  question: string,
  provider: AssistantProvider,
  options: { signal: AbortSignal; beforeSend?: ProviderSendOptions['beforeSend'] },
): Promise<string> {
  if (!task.result.diagnosis)
    throw new Error('follow-up unavailable because no validated diagnosis exists')
  const messages: AssistantMessage[] = [
    {
      role: 'system',
      content: `You answer one follow-up question about a diagnosis you already produced.
You have the same evidence snapshot and the two most recent earlier question-and-answer pairs. Answer in at most four sentences.
Refer to evidence by its id when you rely on it. If the evidence does not answer the question, say what is missing instead of guessing.
Do not propose device actions. Observations are from captured_at, not live.
${DELIVERY_GUIDANCE}`,
    },
    {
      role: 'user',
      content: JSON.stringify({
        target: task.request.target,
        window: task.result.snapshot.window ?? null,
        captured_at: task.result.snapshot.captured_at,
        truncated: task.result.snapshot.truncated,
        diagnosis: task.result.diagnosis,
        evidence: task.result.snapshot.evidence,
        unavailable: task.result.snapshot.unavailable,
        recent_answers: (task.answers ?? [])
          .slice(-2)
          .map(({ question: priorQuestion, answer }) => ({
            question: priorQuestion,
            answer,
          })),
        question,
      }),
    },
  ]
  const raw = await callModel(
    provider,
    messages,
    options.signal,
    task.result.snapshot.evidence.map((item) => item.id),
    options.beforeSend,
    task.request.taskId,
    'diagnose-follow-up',
  )
  return filterFollowUpEvidence(raw, new Set(task.result.snapshot.evidence.map((item) => item.id)))
}

function filterFollowUpEvidence(raw: string, knownIds: Set<string>): string {
  const sentences = raw.split(/(?<=[.!?])\s+|\n+/u)
  const kept = sentences.filter((sentence) => {
    const references = sentence.match(/\bev-[A-Za-z0-9_-]+\b/g) ?? []
    return references.every((id) => knownIds.has(id))
  })
  return (
    kept
      .map((sentence) => sentence.trim())
      .filter(Boolean)
      .join(' ') || 'No answer was retained because it cited evidence that was not in the snapshot.'
  )
}

/** Sends one completion and records the egress metadata (never the content). */
async function callModel(
  provider: AssistantProvider,
  messages: AssistantMessage[],
  signal: AbortSignal,
  evidenceIds: string[] = [],
  beforeSend?: ProviderSendOptions['beforeSend'],
  taskId = '',
  kind = 'diagnose',
): Promise<string> {
  const { host } = classifyEndpoint(provider.baseUrl)
  const bytes = estimateChatRequestBytes(provider, messages, [])
  try {
    const turn = await streamChat(provider, messages, [], () => {}, signal, { beforeSend })
    recordEgress({
      at: new Date().toISOString(),
      host,
      taskId,
      kind,
      bytes,
      evidenceIds,
      status: 'sent',
    })
    return turn.content
  } catch (err) {
    recordEgress({
      at: new Date().toISOString(),
      host,
      taskId,
      kind,
      bytes,
      evidenceIds,
      status: 'failed',
    })
    throw err
  }
}

/** Parses the model's JSON, repairing once with the validator's own message. */
async function parseDiagnosis(
  raw: string,
  provider: AssistantProvider,
  messages: AssistantMessage[],
  signal: AbortSignal,
  evidenceIds: string[],
  beforeSend?: ProviderSendOptions['beforeSend'],
  taskId = '',
): Promise<Diagnosis | null> {
  const first = tryParse(raw)
  const firstCheck = diagnosisSchema.safeParse(first)
  if (firstCheck.success) return firstCheck.data

  // One repair attempt: the model sees exactly what was wrong. A second
  // failure is reported to the operator instead of being retried forever.
  const repairMessages: AssistantMessage[] = [
    ...messages,
    { role: 'assistant', content: raw },
    {
      role: 'user',
      content: `That response does not satisfy the required JSON shape: ${firstCheck.error.message}. Reply with the corrected JSON object only.`,
    },
  ]
  const repaired = await callModel(
    provider,
    repairMessages,
    signal,
    evidenceIds,
    beforeSend,
    taskId,
    'diagnose-repair',
  )
  const checked = diagnosisSchema.safeParse(tryParse(repaired))
  if (!checked.success) return null
  return checked.data
}

function tryParse(raw: string): unknown {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim()
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

/**
 * budgetSnapshot trims evidence to the prompt budget by priority: status
 * evidence first (it explains "no data"), history last (it is bulky). The
 * trimming is visible to the model through `truncated`.
 */
function budgetSnapshot(
  snapshot: DiagnosticsSnapshot,
  targetType: AiTaskRequest['target']['kind'],
): DiagnosticsSnapshot {
  const size = JSON.stringify(snapshot).length
  if (size <= MAX_PROMPT_CHARS) return snapshot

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
  const targetPriority: Partial<Record<AiTaskRequest['target']['kind'], string>> = {
    driver: 'driver_status',
    transport: 'transport_status',
    tag: 'tag_value',
    alert: 'alerts',
    config: 'engine_stats',
    rule: 'alerts',
  }
  const targetKind = targetPriority[targetType]
  const orderedKinds = targetKind
    ? [targetKind, ...priority.filter((kind) => kind !== targetKind)]
    : priority
  const rank = (kind: string) => {
    const index = orderedKinds.indexOf(kind)
    return index < 0 ? orderedKinds.length : index
  }
  const ranked = [...snapshot.evidence].sort((a, b) => rank(a.kind) - rank(b.kind))
  const kept: DiagnosticsSnapshot['evidence'] = []
  let used = 0
  for (const item of ranked) {
    const len = JSON.stringify(item).length
    if (used + len > MAX_PROMPT_CHARS) break
    kept.push(item)
    used += len
  }
  return {
    ...snapshot,
    evidence: kept,
    truncated: true,
    truncated_note: `evidence trimmed to ${kept.length} of ${snapshot.evidence.length} items for the prompt budget`,
  }
}
