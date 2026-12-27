import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { checksFor } from '@/lib/evidenceReview'
import type { BriefingEvidence } from '@/types/briefing'
import type { DiagnosticsEvidence } from '@/types/diagnostics'
import type { EvidenceReview } from '@/types/evidenceReview'

export function ReviewChecks<T extends DiagnosticsEvidence | BriefingEvidence>({
  review,
  evidence,
  renderRecord,
}: {
  review: EvidenceReview
  evidence: T[]
  renderRecord: (row: T) => ReactNode
}) {
  const { t } = useTranslation()
  const byId = new Map(evidence.map((row) => [row.id, row]))
  if (!review.focus.length) return <p>{t('aiTask.checks.insufficient')}</p>
  return (
    <ol className="list-decimal space-y-3 pl-5 [overflow-wrap:anywhere]">
      {review.focus.map(({ id, check }) => {
        const row = byId.get(id)
        if (!row || !checksFor(row).includes(check)) return null
        return (
          <li key={id} className="space-y-1.5">
            <p>{t(`aiTask.checks.${check}`)}</p>
            {renderRecord(row)}
          </li>
        )
      })}
    </ol>
  )
}
