/** Only operator-authored expectations are sent to the preview engine. */
import { z } from 'zod'
import { ruleSamplePointSchema } from '@/types/rulePreview'

export const ruleCaseSchema = z.strictObject({
  name: z.string().max(120).optional(),
  point: ruleSamplePointSchema,
  expected: z.boolean().optional(),
  reason: z.string().max(500).optional(),
})

export const ruleCasesDraftSchema = z.strictObject({
  cases: z.array(ruleCaseSchema).min(1).max(20),
})

const row = z.strictObject({
  index: z.int().min(0).max(19),
  matched: z.boolean(),
  expected: z.boolean().optional(),
  ok: z.boolean(),
  error: z.string().min(1).optional(),
})

export const rulePreviewBatchResponseSchema = z
  .strictObject({
    compile_error: z.string().min(1).optional(),
    results: z.array(row).min(1).max(20),
    errors: z.int().min(0).max(20),
  })
  .refine(({ results, errors, compile_error }) => {
    if (results.some((result, i) => result.index !== i)) return false
    return (
      errors === (compile_error ? results.length : results.filter((result) => result.error).length)
    )
  }, 'Invalid batch results')

export type RuleCaseDraft = z.infer<typeof ruleCaseSchema>
export type RuleCasePoint = RuleCaseDraft['point']
export type RuleCasesDraft = z.infer<typeof ruleCasesDraftSchema>
export type RulePreviewBatchResponse = z.infer<typeof rulePreviewBatchResponseSchema>

export interface RuleCaseScope {
  instanceId: string
  connectionId: string
  generation: number
  rule: string
}

export interface RuleCasesOutcome {
  match: string
  cases: RuleCaseDraft[]
  results: RulePreviewBatchResponse['results']
  compileError?: string
  errors: number
  predictions?: (boolean | undefined)[]
  /** A valid draft is still reusable if the read-only preview request failed. */
  previewFailed?: true
  scope?: RuleCaseScope
}

export function ruleVerdict(row: RulePreviewBatchResponse['results'][number]) {
  if (row.error) return 'errors'
  if (row.expected === undefined) return 'unset'
  return row.matched === row.expected ? 'ok' : 'mismatch'
}

export function summarizeRulePreview(response: RulePreviewBatchResponse) {
  const counts = { compile: 0, errors: 0, mismatch: 0, unset: 0, ok: 0 }
  if (response.compile_error) counts.compile = 1
  else for (const result of response.results) counts[ruleVerdict(result)]++
  return counts
}
