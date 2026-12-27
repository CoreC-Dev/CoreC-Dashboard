import type { BriefingEvidence } from '@/types/briefing'
import type { DiagnosticsEvidence } from '@/types/diagnostics'
import { type EvidenceReview, evidenceReviewSchema, type ReviewFocus } from '@/types/evidenceReview'

type Row = DiagnosticsEvidence | BriefingEvidence

/** Bind each question to the record it actually addresses, not a label or a reply's subject. */
export function checksFor(row: Row): ReviewFocus['check'][] {
  if (('truncated' in row && row.truncated) || ('clipped' in row && row.clipped))
    return ['coverage']
  switch (row.kind) {
    case 'driver_status':
      return ['schedule', 'connection']
    case 'transport_status':
      return row.values.delivery ? ['delivery', 'connection'] : ['connection']
    case 'tag_value':
      return ['quality']
    case 'scheduler_health':
      return ['schedule']
    case 'alert_active':
    case 'alert_fired':
    case 'alert_acked':
    case 'alert_cleared':
    case 'alerts':
      return ['alert']
    case 'write':
    case 'write_history':
      return row.values.outcome_unknown === true ? ['unknown'] : ['receipt']
    case 'config_change':
      return ['change']
    case 'dead_letter':
    case 'dead_letters':
      return ['backlog']
    default:
      return ['coverage']
  }
}

export function reviewOptions(rows: readonly Row[]) {
  return rows.map((row) => ({ id: row.id, checks: checksFor(row) }))
}

export function validateReview(value: unknown, sent: readonly Row[]): EvidenceReview {
  const review = evidenceReviewSchema.parse(value)
  const byId = new Map(sent.map((row) => [row.id, row]))
  if (byId.size !== sent.length) throw new Error('ambiguous evidence')
  for (const { id, check } of review.focus) {
    const row = byId.get(id)
    if (!row || !checksFor(row).includes(check)) throw new Error('invalid evidence selection')
    byId.delete(id)
  }
  return review
}
