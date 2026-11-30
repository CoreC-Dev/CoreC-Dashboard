/**
 * types/diagnosis.ts — the structure a diagnosis must have.
 *
 * Every fact cites evidence ids from the snapshot it was built from; the UI
 * drops facts that cite nothing. Kept in types/ so the rendering components can
 * import it without reaching into the assistant feature.
 */
import { z } from 'zod'
import type { DiagnosticsSnapshot } from '@/types/diagnostics'

/** Evidence ids are the only claims the UI trusts. */
export const diagnosisSchema = z.object({
  summary: z.string(),
  facts: z.array(
    z.object({
      statement: z.string(),
      evidence_ids: z.array(z.string()),
    }),
  ),
  hypotheses: z.array(
    z.object({
      cause: z.string(),
      supporting: z.array(z.string()),
      contradicting: z.array(z.string()),
      confidence: z.enum(['low', 'medium', 'high']),
    }),
  ),
  missing_evidence: z.array(
    z.object({
      what: z.string(),
      why_needed: z.string(),
      how_to_get: z.string(),
    }),
  ),
  next_steps: z.array(
    z.object({
      action: z.string(),
      where: z.string(),
    }),
  ),
})

export type Diagnosis = z.infer<typeof diagnosisSchema>

export interface DiagnosisResult {
  /** Null means no model response passed validation; the snapshot remains usable. */
  diagnosis: Diagnosis | null
  snapshot: DiagnosticsSnapshot
  /** Facts dropped because they cited no evidence in the snapshot. */
  unsupportedFacts: number
  failure?: 'invalid_model_output' | 'model_request_failed'
}
