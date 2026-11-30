/** Structured model draft and deterministic backend verdicts for rule samples. */
import { z } from 'zod'
import { DATA_TYPES, type DataTypeString } from '@/types/config'

export const ruleCaseSchema = z.object({
  name: z.string().max(120).optional(),
  point: z
    .object({
      driver: z.string().min(1).max(120),
      device: z.string().max(120).optional(),
      group: z.string().max(120).optional(),
      tag: z.string().min(1).max(120),
      value: z.union([z.number().finite(), z.boolean(), z.string().max(500), z.null()]),
      type: z.enum(DATA_TYPES),
      quality: z.number().int().min(0).max(2),
      timestamp: z.string().min(1).max(80),
    })
    .strict(),
  expected: z.boolean().optional(),
  reason: z.string().max(500).optional(),
})

export const ruleCasesDraftSchema = z
  .object({
    cases: z.array(ruleCaseSchema).min(1).max(20),
  })
  .strict()

export const rulePreviewBatchResponseSchema = z
  .object({
    compile_error: z.string().optional(),
    results: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        matched: z.boolean(),
        expected: z.boolean().optional(),
        ok: z.boolean(),
        error: z.string().optional(),
      }),
    ),
    errors: z.number().int().nonnegative(),
  })
  .strict()

export type RuleCaseDraft = z.infer<typeof ruleCaseSchema>
export type RuleCasePoint = Omit<RuleCaseDraft['point'], 'type'> & { type: DataTypeString }
export type RuleCasesDraft = z.infer<typeof ruleCasesDraftSchema>
export type RulePreviewBatchResponse = z.infer<typeof rulePreviewBatchResponseSchema>

export interface RuleCasesOutcome {
  match: string
  cases: RuleCaseDraft[]
  results: RulePreviewBatchResponse['results']
  compileError?: string
  errors: number
}
