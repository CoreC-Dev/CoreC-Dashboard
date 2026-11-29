/**
 * components/ai/EvidenceCard.tsx — one cited evidence item.
 *
 * The chip names what was observed (kind + subject); the tooltip carries the
 * values so an operator can check the claim without leaving the panel.
 */
import type React from 'react'
import { Badge } from '@/components/ui/badge'
import type { DiagnosticsEvidence } from '@/types/diagnostics'

export const EvidenceCard: React.FC<{ evidence: DiagnosticsEvidence }> = ({ evidence }) => {
  const label = evidence.subject ? `${evidence.kind} · ${evidence.subject}` : evidence.kind
  const detail = JSON.stringify(evidence.values).slice(0, 300)
  return (
    <Badge
      variant="outline"
      className="text-[10px] font-normal"
      title={`${evidence.id} @ ${evidence.captured_at}\n${detail}`}
    >
      {label}
    </Badge>
  )
}
