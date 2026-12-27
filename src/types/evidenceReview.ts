import { z } from 'zod'

/** Only the priority of read-only questions is model-selected. No model prose is rendered. */
const focusSchema = z.strictObject({
  id: z.string().min(1).max(100),
  check: z.enum([
    'schedule',
    'connection',
    'delivery',
    'quality',
    'alert',
    'receipt',
    'unknown',
    'change',
    'backlog',
    'coverage',
  ]),
})
export type ReviewFocus = z.infer<typeof focusSchema>
export const evidenceReviewSchema = z.strictObject({ focus: z.array(focusSchema).max(6) })
export type EvidenceReview = z.infer<typeof evidenceReviewSchema>
