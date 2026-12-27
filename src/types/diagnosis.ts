import type { DiagnosticsSnapshot } from '@/types/diagnostics'
import type { EvidenceReview } from '@/types/evidenceReview'

export type Diagnosis = EvidenceReview

export interface DiagnosisResult {
  /** Null means no model response passed validation; the snapshot remains usable. */
  diagnosis: Diagnosis | null
  snapshot: DiagnosticsSnapshot
  missingTarget?: boolean
  sentEvidenceCount?: number
  failure?: 'invalid_model_output' | 'model_request_failed'
}
