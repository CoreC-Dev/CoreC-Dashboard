import { z } from 'zod'

/** Batch preview accepts partial DataPoint samples; CoreC validates field types. */
export const rulePreviewBatchInputSchema = z.object({
  match: z.string().min(1),
  cases: z
    .array(
      z
        .object({
          point: z.record(z.string(), z.unknown()),
          expected: z.boolean().optional(),
        })
        .passthrough(),
    )
    .min(1)
    .max(20),
})
