import { useTranslation } from 'react-i18next'
import { ReviewChecks } from '@/components/ai/ReviewChecks'
import { briefingRecords, localBriefingEvidence } from '@/lib/briefingRecords'
import {
  type Brief,
  type BriefingCoverage,
  type BriefingEvidence,
  type BriefingResult,
  briefingRecordKind,
} from '@/types/briefing'

export function BriefingBody({ result }: { result: BriefingResult }) {
  const { t } = useTranslation()
  const { brief, snapshot, failure, skipped } = result
  const { coverage } = snapshot
  const evidence = localBriefingEvidence(snapshot)
  const { active, timeline, actions, unknown, objects } = briefingRecords(evidence)
  const empty = !evidence.length
  const status = empty
    ? t(coverage.some((c) => c.available) ? 'aiBrief.empty' : 'aiBrief.unavailable')
    : failure || skipped
      ? t(`aiBrief.status.${failure ?? skipped}`)
      : null

  return (
    <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
      <header className="space-y-1">
        <h3 className="font-semibold">{t('aiBrief.records')}</h3>
        <p className="text-xs">{t('aiTask.window', snapshot.window)}</p>
        <p className="text-xs">{t('aiTask.capturedAt', { at: snapshot.captured_at })}</p>
        {status && (
          <p role="status" className="font-medium">
            {status}
          </p>
        )}
      </header>
      <section className="space-y-2 rounded border border-status-warning/40 bg-status-warning/10 p-3">
        {snapshot.partial && <p className="font-medium">{t('aiBrief.partial')}</p>}
        <p className="text-xs">{t('aiTask.briefIncomplete')}</p>
        <details open={snapshot.partial || empty}>
          <summary className="cursor-pointer">
            <h3 className="inline font-semibold">{t('aiTask.briefCoverage')}</h3>
          </summary>
          <ul className="divide-y text-xs">
            {coverage.map((source) => (
              <SourceCoverage key={source.source} item={source} />
            ))}
          </ul>
        </details>
      </section>
      {!empty && (
        <>
          <p className="text-xs text-muted-foreground">{t('aiBrief.identity')}</p>
          {unknown.length > 0 && (
            <RecordGroup
              label={t('aiBrief.verify')}
              note={t('aiBrief.verifyNote')}
              rows={unknown}
            />
          )}
          <RecordGroup label={t('aiBrief.active')} note={t('aiBrief.stateNote')} rows={active} />
          <RecordGroup
            label={t('aiTask.briefKnownActions')}
            note={t('aiBrief.actionsNote')}
            rows={actions}
          />
          {timeline.length > 0 && (
            <>
              <details className="rounded border p-2">
                <summary className="cursor-pointer font-semibold">
                  {t('aiBrief.bounds')} · {objects.length}
                </summary>
                <ul className="divide-y text-xs">
                  {objects.map(({ first, last }) => (
                    <li key={first.object_id} className="py-2">
                      <RecordLabel row={first} />
                      {last !== first && <RecordLabel row={last} />}
                    </li>
                  ))}
                </ul>
              </details>
              <RecordGroup label={t('aiTask.briefTimeline')} rows={timeline} />
            </>
          )}
          {brief && <Interpretation brief={brief} evidence={evidence} />}
        </>
      )}
    </div>
  )
}

function SourceCoverage({ item }: { item: BriefingCoverage }) {
  const { t } = useTranslation()
  const reason =
    item.reason === 'timeout' || item.reason === 'invalid'
      ? t(`aiBrief.${item.reason}`)
      : item.reason
  const omissions = Object.entries(item.omitted).map(
    ([kind, n]) => `${t(`aiBrief.kind.${kind}`)} × ${n}`,
  )
  return (
    <li className="space-y-0.5 py-2">
      <h4 className="font-semibold">{t(`aiTask.briefSource.${item.source}`)}</h4>
      {!item.available ? (
        <p>{t('aiTask.briefSourceUnavailable', { reason })}</p>
      ) : (
        <>
          <p>
            {t('aiBrief.retained', {
              included: item.included,
              events: item.in_window,
              active: item.active,
              received: item.received,
              limit: item.limit,
            })}
          </p>
          {item.objects_seen > 0 && (
            <p>
              {t('aiBrief.objects', {
                included: item.objects_included,
                seen: item.objects_seen,
                omitted: item.objects_omitted,
              })}
            </p>
          )}
          {item.first_at && (
            <p>{t('aiBrief.range', { first: item.first_at, last: item.last_at })}</p>
          )}
          {omissions.length > 0 && (
            <p className="font-medium">{t('aiBrief.omitted', { items: omissions.join(' · ') })}</p>
          )}
          {item.total !== undefined && <p>{t('aiBrief.total', { total: item.total })}</p>}
          {(item.has_more || (item.total ?? 0) > item.received) && <p>{t('aiBrief.more')}</p>}
          {item.page_unknown && <p>{t('aiBrief.unknownPage')}</p>}
          {item.registry_partial && <p>{t('aiBrief.registryPartial')}</p>}
          {item.invalid_timestamps > 0 && (
            <p>{t('aiTask.briefInvalidTimes', { count: item.invalid_timestamps })}</p>
          )}
          {item.clipped > 0 && <p>{t('aiBrief.clipped', { count: item.clipped })}</p>}
        </>
      )}
    </li>
  )
}

function RecordLabel({ row }: { row: BriefingEvidence }) {
  const { t } = useTranslation()
  const { values } = row
  const subject = row.kind === 'config_change' ? t('aiTask.briefSource.config_audit') : row.subject
  return (
    <span className="text-xs">
      <strong>{t(`aiBrief.kind.${briefingRecordKind(row)}`)}</strong> ·{' '}
      <bdi className="whitespace-pre-wrap font-mono">{subject}</bdi>
      {values.rule && (
        <>
          {' '}
          · <bdi>{values.rule}</bdi>
        </>
      )}
      <span className="block text-muted-foreground">
        {row.object_id} · {row.id}
      </span>
      {row.kind === 'alert_active' ? (
        <>
          <span className="block">
            {t(values.started_before_window ? 'aiBrief.preexisting' : 'aiBrief.new')} ·{' '}
            {t(values.acked_at_capture ? 'aiBrief.acked' : 'aiBrief.unacked')}
          </span>
          <span className="block">
            {t('aiBrief.fires', {
              first: values.first_fired,
              last: values.last_fired,
              count: Number(values.lifecycle_count),
            })}
          </span>
        </>
      ) : (
        <time className="block" dateTime={row.at}>
          {row.at}
        </time>
      )}
    </span>
  )
}

function RecordDetails({ row }: { row: BriefingEvidence }) {
  return (
    <details className="py-1.5">
      <summary className="cursor-pointer">
        <RecordLabel row={row} />
      </summary>
      <pre className="mt-1 whitespace-pre-wrap rounded bg-muted p-2 text-xs">
        {JSON.stringify(row.values, null, 2)}
      </pre>
    </details>
  )
}

function RecordGroup({
  label,
  rows,
  note,
}: {
  label: string
  rows: BriefingEvidence[]
  note?: string
}) {
  const { t } = useTranslation()
  return (
    <section aria-label={label} className="space-y-1 rounded border p-2">
      {rows.length ? (
        <details open={rows.length <= 4}>
          <summary className="cursor-pointer">
            <h3 className="inline font-semibold">
              {label} · {rows.length}
            </h3>
          </summary>
          <ol className="divide-y">
            {rows.map((row) => (
              <li key={row.id}>
                <RecordDetails row={row} />
              </li>
            ))}
          </ol>
        </details>
      ) : (
        <>
          <h3 className="font-semibold">{label}</h3>
          <p className="text-xs">{t('aiTask.briefNoObservations')}</p>
        </>
      )}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </section>
  )
}

function Interpretation({ brief, evidence }: { brief: Brief; evidence: BriefingEvidence[] }) {
  const { t } = useTranslation()
  return (
    <section
      aria-label={t('aiBrief.interpretation')}
      className="space-y-3 rounded border bg-muted/30 p-3"
    >
      <h3 className="font-semibold">{t('aiBrief.interpretation')}</h3>
      <p className="text-xs">{t('aiTask.briefGenerated')}</p>
      <ReviewChecks
        review={brief}
        evidence={evidence}
        renderRecord={(row) => <RecordDetails row={row} />}
      />
    </section>
  )
}
