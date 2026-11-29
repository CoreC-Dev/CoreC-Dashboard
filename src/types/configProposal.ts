/**
 * types/configProposal.ts — what a model may propose about the configuration.
 *
 * A proposal is a set of field-level changes against one config digest, plus
 * what it could not decide (unknowns) and what could go wrong (risks). It never
 * carries credentials: a change whose path looks like a secret is rejected at
 * the boundary, and the model is told to put such fields in unknowns instead.
 */
import { z } from 'zod'

export const CONFIG_TARGET_KINDS = ['driver', 'transport', 'rule', 'global'] as const
export type ConfigTargetKind = (typeof CONFIG_TARGET_KINDS)[number]

const changeSchema = z.object({
  /** Dotted path into the config, e.g. "drivers.plc1.settings.timeout". */
  path: z.string().min(1),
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
  changes: z.array(changeSchema).min(1),
  unknowns: z.array(z.object({ path: z.string(), question: z.string() })),
  risks: z.array(z.object({ kind: z.string(), detail: z.string() })),
})

export type ConfigProposal = z.infer<typeof configProposalSchema>
export type ConfigChange = z.infer<typeof changeSchema>

/** One applied or skipped change, for the confirm dialog. */
export interface PatchOutcome {
  path: string
  applied: boolean
  why?: string
}
