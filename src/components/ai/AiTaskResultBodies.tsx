import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { EvidenceCard } from '@/components/ai/EvidenceCard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { computeImpact, type ImpactedEntity } from '@/lib/configImpact'
import { isScalarProposalChange, isSecretPath } from '@/lib/configPatch'
import type { ConfigProjection } from '@/types/api'
import type { ConfigProposal } from '@/types/configProposal'
import type { DiagnosisResult } from '@/types/diagnosis'
import type { RuleCasesOutcome } from '@/types/ruleCases'

export interface ConfigProposalResult {
  proposal: ConfigProposal
  projection: ConfigProjection
  impacted: ImpactedEntity[]
}

export const DiagnosisBody: React.FC<{
  result: DiagnosisResult
  answers: { question: string; answer: string }[]
}> = ({ result, answers }) => {
  const { t } = useTranslation()
  const { diagnosis, snapshot, unsupportedFacts } = result
  const evidenceById = new Map(snapshot.evidence.map((e) => [e.id, e]))

  if (!diagnosis) {
    return (
      <div className="space-y-3 text-sm">
        <p
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900"
        >
          {t('aiTask.invalidDiagnosis')}
        </p>
        <p className="text-xs">{t('aiTask.capturedAt', { at: snapshot.captured_at })}</p>
        <section className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('aiTask.fallbackEvidence')}
          </h3>
          {snapshot.evidence.length > 0 ? (
            <ul className="flex flex-wrap gap-1">
              {snapshot.evidence.map((evidence) => (
                <li key={evidence.id}>
                  <EvidenceCard evidence={evidence} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{t('aiTask.noEvidence')}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {t('aiTask.evidenceCount', { count: snapshot.evidence.length })}
          </p>
        </section>
      </div>
    )
  }

  return (
    <div className="space-y-5 text-sm">
      {!diagnosis.facts.length && <p className="font-semibold">{t('assistant.unverified')}</p>}
      <p className="font-medium leading-relaxed">{diagnosis.summary}</p>

      {unsupportedFacts > 0 ? (
        <p className="text-xs text-amber-700">
          {t('aiTask.unsupportedFacts', { count: unsupportedFacts })}
        </p>
      ) : null}

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.facts')}
        </h3>
        <ul className="space-y-2">
          {diagnosis.facts.map((fact) => (
            <li key={fact.statement} className="rounded-md border p-2">
              <p>{fact.statement}</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {fact.evidence_ids.map((id) => {
                  const ev = evidenceById.get(id)
                  return ev ? <EvidenceCard key={id} evidence={ev} /> : null
                })}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.hypotheses')}
        </h3>
        <ul className="space-y-2">
          {diagnosis.hypotheses.map((h) => (
            <li key={h.cause} className="rounded-md border p-2">
              <div className="flex items-center gap-2">
                <span>{h.cause}</span>
                <Badge variant={h.confidence === 'high' ? 'default' : 'secondary'}>
                  {t(`aiTask.confidence.${h.confidence}`)}
                </Badge>
              </div>
              {h.supporting.length > 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('aiTask.supporting')}: {h.supporting.join(' ')}
                </p>
              ) : null}
              {h.contradicting.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('aiTask.contradicting')}: {h.contradicting.join(' ')}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.missingEvidence')}
        </h3>
        <ul className="space-y-1">
          {diagnosis.missing_evidence.map((m) => (
            <li key={m.what} className="text-xs">
              <span className="font-medium">{m.what}</span> — {m.why_needed}{' '}
              <span className="text-muted-foreground">({m.how_to_get})</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t('aiTask.nextSteps')}
        </h3>
        <ol className="list-decimal list-inside space-y-1">
          {diagnosis.next_steps.map((s) => (
            <li key={s.action}>
              {s.action} <span className="text-muted-foreground">({s.where})</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-1 text-xs text-muted-foreground border-t pt-2">
        <div>
          {t('aiTask.capturedAt', { at: snapshot.captured_at })}
          {snapshot.window
            ? ` · ${t('aiTask.window', { since: snapshot.window.since ?? '—', until: snapshot.window.until ?? '—' })}`
            : ''}
        </div>
        {snapshot.truncated ? <div>{snapshot.truncated_note ?? t('aiTask.truncated')}</div> : null}
        {snapshot.unavailable.length > 0 ? (
          <div>
            {t('aiTask.unavailable', { kinds: snapshot.unavailable.map((u) => u.kind).join(', ') })}
          </div>
        ) : null}
        <div>{t('aiTask.evidenceCount', { count: snapshot.evidence.length })}</div>
      </section>

      {answers.length > 0 ? (
        <section className="space-y-2 border-t pt-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {t('aiTask.followUps')}
          </h3>
          {answers.map((a) => (
            <div key={a.question} className="text-xs">
              <p className="font-medium">{a.question}</p>
              <p className="font-semibold">{t('assistant.unverified')}</p>
              <p className="text-muted-foreground">{a.answer}</p>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  )
}

export const ProposalBody: React.FC<{
  result: ConfigProposalResult
  onStage: (selected: ConfigProposal['changes']) => void
  stageMessage: string | null
}> = ({ result, onStage, stageMessage }) => {
  const { t } = useTranslation()
  const [selectedIndexes, setSelectedIndexes] = useState<Set<number>>(() => new Set())
  const selectedChanges = result.proposal.changes.filter((_, index) => selectedIndexes.has(index))
  const impacted = computeImpact(result.projection, {
    ...result.proposal,
    changes: selectedChanges,
  })

  return (
    <div className="space-y-4 text-sm">
      <p className="break-all text-xs">
        {t('aiTask.proposalDigest', { digest: result.proposal.config_digest })}
      </p>
      <section className="space-y-2">
        <h3 className="font-semibold">{t('aiTask.proposalChanges')}</h3>
        {!result.proposal.changes.length && (
          <p role="status">
            {t(
              result.proposal.unknowns.length
                ? 'aiTask.proposalInsufficient'
                : 'aiTask.proposalNoChange',
            )}
          </p>
        )}
        {result.proposal.changes.map((change, index) => {
          const secret = isSecretPath(change.path)
          const allowed = !secret && isScalarProposalChange(change)
          return (
            <div key={`${change.path}:${index}`} className="rounded-md border p-2">
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={selectedIndexes.has(index)}
                  disabled={!allowed}
                  onCheckedChange={(checked) =>
                    setSelectedIndexes((current) => {
                      const next = new Set(current)
                      if (checked === true) next.add(index)
                      else next.delete(index)
                      return next
                    })
                  }
                  aria-label={t('aiTask.proposalSelectChange', { path: change.path })}
                />
                <span className="font-mono text-xs break-all">{change.path}</span>
                <Badge variant="secondary">{t(`aiTask.confidence.${change.confidence}`)}</Badge>
              </label>
              {!allowed ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  {t(secret ? 'aiTask.secretProposalHidden' : 'aiTask.proposalUnsafe')}
                </p>
              ) : (
                <p className="mt-1 break-all text-xs">
                  {JSON.stringify(change.before ?? null)} → {JSON.stringify(change.after)}
                </p>
              )}
              {!secret && <p className="mt-1 text-xs text-muted-foreground">{change.reason}</p>}
            </div>
          )
        })}
      </section>
      {impacted.length ? (
        <section className="space-y-1">
          <h3 className="font-semibold">{t('aiTask.proposalImpact')}</h3>
          <ul className="list-disc pl-5 text-xs">
            {impacted.map((item) => (
              <li key={`${item.kind}:${item.name}`}>
                {item.kind}: {item.name}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {result.proposal.unknowns.length ? (
        <section className="space-y-1">
          <h3 className="font-semibold">{t('aiTask.proposalUnknowns')}</h3>
          <ul className="list-disc pl-5 text-xs">
            {result.proposal.unknowns.map((item) => (
              <li key={item.path}>
                {item.path}: {item.question}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {result.proposal.risks.length ? (
        <section className="space-y-1">
          <h3 className="font-semibold">{t('aiTask.proposalRisks')}</h3>
          <ul className="list-disc pl-5 text-xs">
            {result.proposal.risks.map((item, index) => (
              <li key={`${item.kind}:${index}`}>
                {item.kind}: {item.detail}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {result.proposal.changes.length > 0 && (
        <Button
          className="h-auto py-2 whitespace-normal"
          onClick={() => onStage(selectedChanges)}
          disabled={selectedChanges.length === 0}
        >
          {t('aiTask.proposalStage')}
        </Button>
      )}
      {stageMessage ? (
        <p className="text-xs" role="status">
          {stageMessage}
        </p>
      ) : null}
    </div>
  )
}

export const RuleCasesBody: React.FC<{ result: RuleCasesOutcome }> = ({ result }) => {
  const { t } = useTranslation()
  return (
    <div className="space-y-3 text-sm">
      <p className="rounded border bg-muted/30 p-2 font-mono text-xs">{result.match}</p>
      {result.compileError ? (
        <p role="alert" className="text-destructive">
          {t('aiTask.ruleCompileError')}: {result.compileError}
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{t('aiTask.rulePreviewLimits')}</p>
          <div className="overflow-x-auto rounded border">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b bg-muted/40">
                  <th className="p-2">{t('aiTask.ruleCase')}</th>
                  <th className="p-2">{t('aiTask.ruleSample')}</th>
                  <th className="p-2">{t('aiTask.ruleExpected')}</th>
                  <th className="p-2">{t('aiTask.ruleActual')}</th>
                </tr>
              </thead>
              <tbody>
                {result.cases.map((testCase, index) => {
                  const verdict = result.results.find((item) => item.index === index)
                  return (
                    <tr
                      key={`${testCase.name ?? 'case'}:${index}`}
                      className={verdict?.ok === false ? 'border-t bg-destructive/10' : 'border-t'}
                    >
                      <td className="p-2">
                        {testCase.name ?? `${t('aiTask.ruleCase')} ${index + 1}`}
                        <div className="text-muted-foreground">{testCase.reason}</div>
                      </td>
                      <td className="p-2 font-mono">
                        {testCase.point.driver}/{testCase.point.tag} ={' '}
                        {JSON.stringify(testCase.point.value)}
                      </td>
                      <td className="p-2">
                        {testCase.expected === undefined ? '—' : String(testCase.expected)}
                      </td>
                      <td className="p-2">
                        {verdict
                          ? (verdict.error ?? String(verdict.matched))
                          : t('aiTask.ruleNoVerdict')}
                        {verdict?.ok === false ? (
                          <span className="ml-2 font-semibold text-destructive">
                            {t('aiTask.ruleMismatch')}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            {t('aiTask.ruleErrorCount', { count: result.errors })}
          </p>
        </>
      )}
    </div>
  )
}
