import { useTranslation } from 'react-i18next'
import { EvidenceCard } from '@/components/ai/EvidenceCard'
import { ReviewChecks } from '@/components/ai/ReviewChecks'
import { isDiagnosisSnapshotExpired } from '@/lib/aiTaskSnapshot'
import type { AiTaskAnswer } from '@/types/aiTask'
import type { Diagnosis, DiagnosisResult } from '@/types/diagnosis'

export function ObservationList({ result }: { result: DiagnosisResult }) {
  const { t } = useTranslation()
  const { snapshot, sentEvidenceCount, missingTarget } = result
  const status = snapshot.evidence.filter(
    (e) => e.kind === 'driver_status' || e.kind === 'transport_status',
  )
  const others = snapshot.evidence.filter((e) => !status.includes(e))
  return (
    <section className="space-y-2 text-sm" aria-label={t('aiTask.observations')}>
      <div className="space-y-1">
        <h3 className="font-semibold">{t('aiTask.observations')}</h3>
        <p className="text-xs text-muted-foreground">
          {t('aiTask.capturedAt', { at: snapshot.captured_at })} ·{' '}
          {t('aiTask.evidenceCount', { count: snapshot.evidence.length })} ·{' '}
          {t('aiTask.sourceVersion', { version: snapshot.schema_version })}
        </p>
        {isDiagnosisSnapshotExpired(result) && (
          <p className="text-xs font-medium">{t('aiTask.oldSnapshot')}</p>
        )}
        {missingTarget && (
          <p role="status" className="font-medium">
            {t('aiTask.missingTarget')}
          </p>
        )}
        {!snapshot.evidence.length && <p>{t('aiTask.noEvidence')}</p>}
      </div>
      {status.map((e) => (
        <EvidenceCard key={e.id} evidence={e} />
      ))}
      {status.some((e) => e.kind === 'driver_status' && e.values.paused !== false) && (
        <p className="text-xs">
          {t(
            status.some((e) => e.values.paused === true)
              ? 'aiTask.pauseNotice'
              : 'aiTask.pauseUnknown',
          )}
        </p>
      )}
      {snapshot.truncated || snapshot.truncated_reasons?.length ? (
        <p className="text-xs font-medium">
          {t('aiTask.truncated')} {snapshot.truncated_note}{' '}
          {snapshot.truncated_reasons?.join(' · ')}
        </p>
      ) : null}
      {snapshot.tag_values_complete !== true && others.some((e) => e.kind === 'tag_value') && (
        <p className="text-xs">{t('aiTask.partialPoints')}</p>
      )}
      {snapshot.unavailable.length > 0 && (
        <div className="rounded-md bg-muted p-2 text-xs">
          <h4 className="font-medium">{t('aiTask.missingEvidence')}</h4>
          <ul>
            {snapshot.unavailable.map((g) => (
              <li key={`${g.kind}:${g.reason}`}>
                {g.kind} · {g.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {sentEvidenceCount !== undefined && sentEvidenceCount < snapshot.evidence.length && (
        <p className="text-xs">{t('aiTask.promptSubset', { count: sentEvidenceCount })}</p>
      )}
      {others.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer py-2 text-xs font-medium">
            {t('aiTask.fallbackEvidence')} · {others.length}
          </summary>
          {others.map((e) => (
            <EvidenceCard key={e.id} evidence={e} />
          ))}
        </details>
      )}
    </section>
  )
}

export function DiagnosisBody({
  result,
  answers,
}: {
  result: DiagnosisResult
  answers: AiTaskAnswer[]
}) {
  const { t } = useTranslation()
  const { diagnosis: d, snapshot } = result
  const checks = (review: Diagnosis) => (
    <ReviewChecks
      review={review}
      evidence={snapshot.evidence}
      renderRecord={(row) => <EvidenceCard evidence={row} />}
    />
  )
  return (
    <div className="space-y-4 text-sm">
      <ObservationList result={result} />
      {result.failure && (
        <p role="status" className="rounded-md border p-3">
          {t('aiTask.invalidDiagnosis')}
        </p>
      )}
      {d && (
        <section className="space-y-3 border-t pt-3" aria-label={t('aiTask.interpretation')}>
          <h3 className="font-semibold">{t('aiTask.interpretation')}</h3>
          <p className="text-xs font-medium">{t('aiTask.briefGenerated')}</p>
          {checks(d)}
          {answers.map(({ question, answer, askedAt }) => (
            <div key={askedAt} className="border-t pt-2 space-y-1 [overflow-wrap:anywhere]">
              <p className="font-semibold">{question}</p>
              {checks(answer)}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
