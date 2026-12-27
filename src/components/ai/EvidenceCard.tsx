import { useTranslation } from 'react-i18next'
import type { DiagnosticsEvidence } from '@/types/diagnostics'

/** Keep the provenance and the complete record accessible without hover. */
export function EvidenceCard({ evidence: e }: { evidence: DiagnosticsEvidence }) {
  const { t } = useTranslation()
  const v = e.values
  const label = [e.kind, e.subject, typeof v.device === 'string' ? v.device : '']
    .filter(Boolean)
    .join(' · ')
  return (
    <details className="rounded-lg border bg-card text-card-foreground text-xs [overflow-wrap:anywhere]">
      <summary className="cursor-pointer p-2.5 leading-5 focus-visible:outline-ring">
        <span className="font-medium">{label}</span>{' '}
        <span className="text-muted-foreground">
          {e.id} · {t(`aiTask.scope.${e.scope ?? 'unknown'}`)}
        </span>
        {e.truncated && <strong> · {t('aiTask.truncated')}</strong>}
        <span className="block space-x-2">
          {[
            'state',
            'paused',
            'error_count',
            'last_read',
            'last_publish',
            'queue_size',
            'failed',
            'published',
            'value',
            'quality',
            'timestamp',
            'age_sec',
            'stale',
            'active_now',
            'outcome_unknown',
            'request_id',
          ].map((field) => {
            const value = v[field]
            if (value == null) return null
            if (field === 'value' && v.value_redacted)
              return <span key={field}>{t('aiTask.redactedValue')}</span>
            return (
              <span key={field} className="inline-block max-w-full">
                {t(`aiTask.fields.${field}`)}:{' '}
                <b className="font-mono">
                  {typeof value === 'boolean'
                    ? t(value ? 'aiTask.yes' : 'aiTask.no')
                    : String(value)}
                </b>
              </span>
            )
          })}
        </span>
      </summary>
      <pre className="border-t p-2 whitespace-pre-wrap break-all">{JSON.stringify(e, null, 2)}</pre>
    </details>
  )
}
