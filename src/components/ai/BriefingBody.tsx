import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/badge'
import type { BriefClaim, BriefingEvidence, BriefingResult } from '@/types/briefing'

export function BriefingBody({ result }: { result: BriefingResult }) {
  const { t } = useTranslation()
  const { brief, snapshot } = result
  const evidenceById = new Map(snapshot.evidence.map((item) => [item.id, item]))
  const citations = (ids: string[]) => (
    <div className="mt-1 flex flex-wrap gap-1">
      {ids.map((id) => {
        const evidence = evidenceById.get(id)
        return evidence ? <Citation key={id} evidence={evidence} /> : null
      })}
    </div>
  )
  const claims = (key: string, items: BriefClaim[]) => (
    <section className="space-y-2">
      <h3 className="font-semibold">{t(key)}</h3>
      {items.length ? (
        items.map((item, index) => (
          <div key={`${item.statement}:${index}`} className="rounded border p-2">
            <p>{item.statement}</p>
            {citations(item.evidence_ids)}
          </div>
        ))
      ) : (
        <p className="text-xs text-muted-foreground">{t('aiTask.briefNoObservations')}</p>
      )}
    </section>
  )

  return (
    <div className="space-y-4 text-sm">
      <section className="space-y-2 rounded border border-status-warning/40 bg-status-warning/10 p-3">
        <h3 className="font-semibold">{t('aiTask.briefCoverage')}</h3>
        <p className="text-xs">{t('aiTask.briefIncomplete')}</p>
        <p className="text-xs">{t('aiTask.window', snapshot.window)}</p>
        <p className="text-xs">{t('aiTask.capturedAt', { at: snapshot.captured_at })}</p>
        {snapshot.truncated ? <p className="text-xs font-medium">{t('aiTask.truncated')}</p> : null}
        <ul className="space-y-1 text-xs">
          {snapshot.coverage.map((source) => (
            <li key={source.source}>
              <span className="font-medium">{t(`aiTask.briefSource.${source.source}`)}</span>:{' '}
              {source.available
                ? t('aiTask.briefSourceCount', {
                    included: source.included,
                    observed: source.in_window,
                    received: source.received,
                    limit: source.limit,
                  })
                : t('aiTask.briefSourceUnavailable', { reason: source.reason ?? '—' })}
              {source.capped ? ` · ${t('aiTask.briefCapped')}` : ''}
              {source.invalid_timestamps
                ? ` · ${t('aiTask.briefInvalidTimes', { count: source.invalid_timestamps })}`
                : ''}
            </li>
          ))}
        </ul>
      </section>
      <p className="text-xs text-muted-foreground">{t('aiTask.briefGenerated')}</p>
      {!snapshot.evidence.length && <p className="font-semibold">{t('assistant.unverified')}</p>}
      <p className="font-medium leading-relaxed">{brief.summary}</p>
      <section className="space-y-2">
        <h3 className="font-semibold">{t('aiTask.briefAffected')}</h3>
        {brief.affected_objects.map((item, index) => (
          <div key={`${item.name}:${index}`} className="rounded border p-2">
            <p className="font-mono text-xs">{item.name}</p>
            <p>{item.statement}</p>
            {citations(item.evidence_ids)}
          </div>
        ))}
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">{t('aiTask.briefTimeline')}</h3>
        <ol className="space-y-2">
          {brief.timeline.map((item, index) => (
            <li key={`${item.at}:${index}`} className="rounded border p-2">
              <time className="text-xs text-muted-foreground">{item.at}</time>
              <p>{item.statement}</p>
              {citations(item.evidence_ids)}
            </li>
          ))}
        </ol>
      </section>
      {claims('aiTask.briefCommonErrors', brief.common_errors)}
      {claims('aiTask.briefKnownActions', brief.known_actions)}
      <section className="space-y-2">
        <h3 className="font-semibold">{t('aiTask.briefFollowUp')}</h3>
        <ul className="list-disc space-y-1 pl-4">
          {brief.follow_up_checks.map((item, index) => (
            <li key={`${item.what}:${index}`}>
              {item.what} — <span className="text-muted-foreground">{item.why_needed}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function Citation({ evidence }: { evidence: BriefingEvidence }) {
  return (
    <Badge
      variant="outline"
      className="text-[10px] font-normal"
      title={`${evidence.id} @ ${evidence.at}\n${JSON.stringify(evidence.values)}`}
    >
      {evidence.id} · {evidence.subject}
    </Badge>
  )
}
