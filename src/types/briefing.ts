/** Separate bounded source records from optional, unverified interpretation. */
import type { AiTaskWindow } from '@/types/aiTask'
import type { EvidenceReview } from '@/types/evidenceReview'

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

export interface BriefingEvidence {
  id: string
  /** Source-local object, identified independently of its display label. */
  object_id: string
  source: BriefingSource
  kind:
    | 'alert_active'
    | 'alert_fired'
    | 'alert_acked'
    | 'alert_cleared'
    | 'write'
    | 'dead_letter'
    | 'config_change'
  /** Event time, or last fire for an active registry entry (not a new event). */
  at: string
  subject: string
  /** Structured target fields, never parsed back out of the label. */
  values: Record<string, string | number | boolean>
  clipped?: true
}

/** The label for an outcome comes only from typed fields, never from error or model text. */
export function briefingRecordKind(item: BriefingEvidence) {
  if (item.kind === 'write') {
    if (item.values.outcome_unknown === true) return 'write_unknown'
    return item.values.success === true ? 'write_succeeded' : 'write_failed'
  }
  if (item.kind === 'config_change') return item.values.action === 'reload' ? 'reload' : 'patch'
  return item.kind
}

export interface BriefingCoverage {
  source: BriefingSource
  available: boolean
  received: number
  /** Timed events only; active registry state is counted separately. */
  in_window: number
  active: number
  included: number
  limit: number
  capped: boolean
  invalid_timestamps: number
  clipped: number
  objects_seen: number
  objects_included: number
  objects_omitted: number
  omitted: Partial<Record<ReturnType<typeof briefingRecordKind>, number>>
  /** Earliest and latest retained events; neither is a promise of continuous coverage. */
  first_at?: string
  last_at?: string
  /** Pagination is for the server's since query, not the locally closed window. */
  has_more?: boolean
  total?: number
  page_unknown?: boolean
  registry_partial?: boolean
  history_bounded: true
  reason?: string
}

export interface BriefingSnapshot {
  generation: number
  captured_at: string
  window: AiTaskWindow
  /** Bounded model projection. Device aliases are local to this snapshot. */
  evidence: BriefingEvidence[]
  /** Local write and dead-letter receipts, keyed by evidence ID. Never sent to the model. */
  localReceipts: ReadonlyMap<string, BriefingEvidence>
  coverage: BriefingCoverage[]
  truncated: boolean
  partial: boolean
  /** Bounded histories and independent REST reads are never exhaustive. */
  complete: false
}

export interface BriefingResult {
  snapshot: BriefingSnapshot
  brief: Brief | null
  failure?: 'model_request_failed' | 'invalid_model_output'
  skipped?: 'evidence_only' | 'no_observations' | 'no_provider'
}

export type Brief = EvidenceReview
