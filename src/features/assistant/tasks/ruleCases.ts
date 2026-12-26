/** Generate bounded rule samples, then let CoreC evaluate each sample. */
import { getConnectionGeneration } from '@/api/activeConnection'
import { previewRulesBatch } from '@/api/endpoints'
import type { ProviderSendOptions } from '@/features/assistant/provider'
import { estimateChatRequestBytes, streamChat } from '@/features/assistant/provider'
import { classifyEndpoint, recordEgress } from '@/lib/aiEgress'
import type { AiTaskRequest } from '@/types/aiTask'
import type { AssistantMessage, AssistantProvider } from '@/types/assistant'
import {
  type RuleCasesOutcome,
  ruleCasesDraftSchema,
  rulePreviewBatchResponseSchema,
} from '@/types/ruleCases'

const SYSTEM_PROMPT = `Create boundary test samples for one CoreC match expression.
Return only JSON: {"cases":[{"name":"short label","point":{"driver":"...","device":"optional","group":"optional","tag":"...","value":number|string|boolean,"type":"float64|int64|uint64|int|int8|int16|int32|uint|uint8|uint16|uint32|bool|string","quality":0,"timestamp":"RFC3339"},"expected":true,"reason":"why this boundary matters"}]}.
Create at most 12 diverse, plausible boundary samples. Do not change the expression, invent device state, or claim a backend verdict. Omit expected if it cannot be determined from the expression. Quality is 0 for good, 1 for bad, 2 for uncertain. Use only fields that the expression can inspect and keep sample values consistent with type.`

export async function runRuleCases(
  request: AiTaskRequest,
  provider: AssistantProvider,
  options: { signal: AbortSignal; beforeSend?: ProviderSendOptions['beforeSend'] },
): Promise<RuleCasesOutcome> {
  const generation = getConnectionGeneration()
  const match = request.instruction?.trim()
  if (!match) throw new Error('rule match expression is required')
  const messages: AssistantMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify({ match, target: request.target }) },
  ]
  const { host } = classifyEndpoint(provider.baseUrl)
  const bytes = estimateChatRequestBytes(provider, messages, [])
  let content: string
  try {
    const response = await streamChat(provider, messages, [], () => {}, options.signal, {
      beforeSend: options.beforeSend,
    })
    content = response.content
    recordEgress({
      at: new Date().toISOString(),
      taskId: request.taskId,
      host,
      kind: request.kind,
      bytes,
      evidenceIds: [],
      status: 'sent',
    })
  } catch (error) {
    recordEgress({
      at: new Date().toISOString(),
      taskId: request.taskId,
      host,
      kind: request.kind,
      bytes,
      evidenceIds: [],
      status: 'failed',
    })
    throw error
  }
  options.signal.throwIfAborted()
  if (generation !== getConnectionGeneration())
    throw new DOMException('Connection changed', 'AbortError')
  const raw = JSON.parse(
    content
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/, '')
      .trim(),
  ) as unknown
  const draft = ruleCasesDraftSchema.parse(raw)
  if (draft.cases.length > 12) throw new Error('model returned more than 12 rule cases')
  const response = rulePreviewBatchResponseSchema.parse(
    await previewRulesBatch(
      match,
      draft.cases.map(({ point, expected }) => ({ point, expected })),
    ),
  )
  return {
    match,
    cases: draft.cases,
    results: response.results,
    ...(response.compile_error ? { compileError: response.compile_error } : {}),
    errors: response.errors,
  }
}
