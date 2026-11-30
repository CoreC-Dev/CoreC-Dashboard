/** A recap describes retained observations, never a complete incident reconstruction. */
import { z } from 'zod'
import type { AiTaskWindow } from '@/types/aiTask'

export const BRIEFING_SOURCES = [
  'alerts',
  'write_history',
  'dead_letters_engine',
  'dead_letters_ingress',
  'config_audit',
] as const
export type BriefingSource = (typeof BRIEFING_SOURCES)[number]

export const BRIEFING_SOURCE_LIMIT = 100
export const BRIEFING_EVIDENCE_LIMIT = 200
export const BRIEFING_EVIDENCE_BYTES = 64 * 1024

const evidenceIds = z.array(z.string().min(1).max(100)).min(1).max(12)
const statement = z.string().min(1).max(800)
const claimSchema = z.object({ statement, evidence_ids: evidenceIds }).strict()

export const briefSchema = z
  .object({
    summary: z.string().min(1).max(1600),
    affected_objects: z
      .array(
        z
          .object({
            name: z.string().min(1).max(200),
            statement,
            evidence_ids: evidenceIds,
          })
          .strict(),
      )
      .max(20),
    timeline: z
      .array(
        z
          .object({
            at: z.iso.datetime({ offset: true }),
            statement,
            evidence_ids: evidenceIds,
          })
          .strict(),
      )
      .max(30),
    common_errors: z.array(claimSchema).max(12),
    known_actions: z.array(claimSchema).max(12),
    follow_up_checks: z
      .array(
        z
          .object({
            what: z.string().min(1).max(400),
            why_needed: z.string().min(1).max(800),
          })
          .strict(),
      )
      .max(12),
  })
  .strict()

export type Brief = z.infer<typeof briefSchema>
export type BriefClaim = z.infer<typeof claimSchema>

export interface BriefingEvidence {
  id: string
  source: BriefingSource
  kind:
    | 'alert_active'
    | 'alert_fired'
    | 'alert_acked'
    | 'alert_cleared'
    | 'write'
    | 'dead_letter'
    | 'config_change'
  at: string
  subject: string
  /** Only explicit scalar projections cross the model boundary; never commands or raw config. */
  values: Record<string, string | number | boolean>
}

export interface BriefingCoverage {
  source: BriefingSource
  available: boolean
  received: number
  in_window: number
  included: number
  limit: number
  capped: boolean
  invalid_timestamps: number
  /** All source histories are bounded; even a non-capped response cannot establish completeness. */
  history_bounded: true
  reason?: string
}

export interface BriefingSnapshot {
  captured_at: string
  window: AiTaskWindow
  evidence: BriefingEvidence[]
  coverage: BriefingCoverage[]
  truncated: boolean
  /** In-memory rings and non-atomic REST reads cannot establish an exhaustive incident history. */
  complete: false
}

export interface BriefingResult {
  brief: Brief
  snapshot: BriefingSnapshot
}

/** References and timeline timestamps must resolve to the exact supplied observations. */
export function validateBrief(value: unknown, evidence: BriefingEvidence[]): Brief {
  const brief = briefSchema.parse(value)
  const byId = new Map(evidence.map((item) => [item.id, item]))
  const claims = [
    ...brief.affected_objects,
    ...brief.timeline,
    ...brief.common_errors,
    ...brief.known_actions,
  ]
  for (const claim of claims) {
    if (claim.evidence_ids.some((id) => !byId.has(id))) {
      throw new Error('brief cites an unknown evidence id')
    }
  }
  for (const action of brief.known_actions) {
    if (
      !action.evidence_ids.some((id) => {
        const item = byId.get(id)!
        return (
          item.kind === 'alert_acked' ||
          item.kind === 'config_change' ||
          (item.kind === 'write' && item.values.success === true)
        )
      })
    ) {
      throw new Error('brief handling claim has no recorded action')
    }
  }
  for (const event of brief.timeline) {
    if (!event.evidence_ids.some((id) => Date.parse(byId.get(id)!.at) === Date.parse(event.at))) {
      throw new Error('brief timeline timestamp is not supported by cited evidence')
    }
  }
  return {
    ...brief,
    timeline: [...brief.timeline].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
  }
}
