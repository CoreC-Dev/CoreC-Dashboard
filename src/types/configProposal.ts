/**
 * types/configProposal.ts — what a model may propose about the configuration.
 *
 * A proposal is a set of field-level changes against one config digest, plus
 * what it could not decide (unknowns) and what could go wrong (risks). It never
 * carries credentials: a change whose path looks like a secret is rejected at
 * the boundary, and the model is told to put such fields in unknowns instead.
 */
import { z } from 'zod'
import type { ConfigProjection } from '@/types/configProjection'

export const CONFIG_TARGET_KINDS = ['driver', 'transport', 'rule', 'global'] as const
export type ConfigTargetKind = (typeof CONFIG_TARGET_KINDS)[number]

const changeSchema = z.object({
  /** Dotted path into the config, e.g. "drivers.plc1.settings.timeout". */
  path: z.string().min(1).max(512),
  before: z.unknown().optional(),
  after: z.unknown(),
  reason: z.string().min(1),
  confidence: z.enum(['low', 'medium', 'high']),
})

export const configProposalSchema = z.object({
  /** Must equal the digest of the projection the model was shown. */
  config_digest: z.string().min(1),
  target: z.object({
    kind: z.enum(CONFIG_TARGET_KINDS),
    name: z.string().min(1),
  }),
  changes: z.array(changeSchema).max(64),
  unknowns: z.array(z.object({ path: z.string(), question: z.string() })),
  risks: z.array(z.object({ kind: z.string(), detail: z.string() })),
})

export type ConfigProposal = z.infer<typeof configProposalSchema>
export type ConfigChange = z.infer<typeof changeSchema>

export interface ImpactedEntity {
  kind: ConfigTargetKind
  name: string
  why: string
  relation?: 'required' | 'possible' | 'unknown' | 'disabled' | 'shadowed'
}

export interface ConfigProposalResult {
  proposal: ConfigProposal
  /** The exact scoped, redacted source used to interpret model paths. */
  projection: ConfigProjection
  impacted: ImpactedEntity[]
  observation?: DriverObservation
  generation?: number
}

export interface DriverObservation {
  subject: string
  captured_at: string
  values: Record<string, string | number | boolean>
}

export const reviewInstructionSchema = z.object({
  goal: z.string().trim().min(1),
  constraints: z.string(),
  diagnosis: z.object({ taskId: z.string(), capturedAt: z.string() }).optional(),
})
export type ReviewInstruction = z.infer<typeof reviewInstructionSchema>

/** One applied or skipped change, for the confirm dialog. */
export interface PatchOutcome {
  path: string
  applied: boolean
  why?: string
}
