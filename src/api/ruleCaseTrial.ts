import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { previewRulesBatch } from '@/api/endpoints'
import type { RuleCaseDraft, RuleCaseScope, RuleCasesOutcome } from '@/types/ruleCases'
import { rulePreviewBatchInputSchema } from '@/types/rulePreview'

export function currentRuleSite(scope: RuleCaseScope): boolean {
  const connection = getActiveConnection()
  return (
    scope.generation === getConnectionGeneration() &&
    connection?.instanceId === scope.instanceId &&
    connection.baseUrl === scope.connectionId
  )
}

export function checkRuleSite(scope: RuleCaseScope, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!currentRuleSite(scope)) throw new DOMException('Connection changed', 'AbortError')
}

/** Send only the wire fields. Names, reasons and model predictions are local annotations. */
export async function runRuleTrial(
  scope: RuleCaseScope,
  match: string,
  cases: RuleCaseDraft[],
  signal: AbortSignal,
): Promise<RuleCasesOutcome> {
  const batch = rulePreviewBatchInputSchema.parse({
    match,
    cases: cases.map(({ point, expected }) =>
      expected === undefined ? { point } : { point, expected },
    ),
  })
  checkRuleSite(scope, signal)
  const {
    results,
    errors,
    compile_error: compileError,
  } = await previewRulesBatch(batch.match, batch.cases)
  checkRuleSite(scope, signal)
  if (
    results.length !== cases.length ||
    results.some((row, index) => row.index !== index || row.expected !== cases[index].expected)
  )
    throw new Error('Preview response does not match submitted cases')
  return { scope, match, cases, results, errors, compileError }
}
