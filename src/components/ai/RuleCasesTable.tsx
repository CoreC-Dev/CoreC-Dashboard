import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { choice, qualities, trialButton } from '@/components/ai/RuleCasesEditor'
import { Button } from '@/components/ui/button'
import {
  type RuleCaseDraft,
  type RuleCasePoint,
  type RuleCasesOutcome,
  ruleVerdict,
  summarizeRulePreview,
} from '@/types/ruleCases'

export interface SampleRow {
  sample: RuleCaseDraft
  prediction?: boolean
}

interface RowActions {
  edit: (index: number) => void
  remove: (index: number) => void
  expect: (index: number, value: boolean | undefined) => void
}

function PointInput({ point }: { point: RuleCasePoint }) {
  const { t } = useTranslation()
  const entries = [
    [t('common.value'), JSON.stringify(point.value)],
    [t('common.type'), point.type],
    [t('common.quality'), `${point.quality} · ${t(qualities[point.quality])}`],
    [t('common.driver'), point.driver],
    [t('common.device'), point.device ?? '—'],
    [t('common.group'), point.group ?? '—'],
    [t('common.tag'), point.tag],
    [t('common.timestamp'), point.timestamp],
  ]
  if (point.is_stale !== undefined) entries.push([t('common.stale'), String(point.is_stale)])
  if (point.metadata) entries.push([t('aiRules.metadata'), JSON.stringify(point.metadata)])
  return (
    <dl className="text-xs font-normal">
      {entries.map(([label, content]) => (
        <div key={label} className="my-1">
          <dt className="inline text-muted-foreground">{label}: </dt>
          <dd className="inline whitespace-pre-wrap font-mono">{content}</dd>
        </div>
      ))}
    </dl>
  )
}

export function RuleCasesTable({
  rows,
  outcome,
  actions,
  disabled,
}: {
  rows: SampleRow[]
  outcome?: RuleCasesOutcome
  actions?: RowActions
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const label = (value: boolean) => t(value ? 'aiRules.match' : 'aiRules.noMatch')
  const counts =
    outcome && summarizeRulePreview({ ...outcome, compile_error: outcome.compileError })
  return (
    <>
      {counts && (
        <p role="status" className="font-medium">
          {t('aiRules.counts', counts)}
        </p>
      )}
      {outcome?.compileError && (
        <p role="alert" className="text-destructive">
          {t('aiRules.compile')} <code className="whitespace-pre-wrap">{outcome.compileError}</code>
        </p>
      )}
      <table className="w-full table-fixed text-left text-sm [overflow-wrap:anywhere]">
        <caption className="pb-2 text-left font-medium">
          {t('aiRules.samples', { count: rows.length })}
        </caption>
        <thead className="bg-muted">
          <tr>
            <th scope="col" className="w-[55%] p-2">
              {t('aiRules.input')}
            </th>
            <th scope="col" className="p-2">
              {t('aiRules.result')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ sample, prediction }, index) => {
            const result = !outcome?.compileError ? outcome?.results[index] : undefined
            const status = result && ruleVerdict(result)
            const inputId = `${id}-expected-${index}`
            const number = index + 1
            return (
              <tr
                key={number}
                className={status === 'mismatch' ? 'border-t bg-destructive/10' : 'border-t'}
              >
                <th scope="row" className="align-top p-2 font-medium">
                  {t('aiRules.sample', { index: number })}
                  {sample.name && ` · ${sample.name}`}
                  <PointInput point={sample.point} />
                  {sample.reason && (
                    <p className="font-normal text-xs text-muted-foreground">{sample.reason}</p>
                  )}
                </th>
                <td className="align-top p-2 space-y-2">
                  {actions ? (
                    <div>
                      <label htmlFor={inputId}>
                        {t('aiRules.expected')} <span className="sr-only">{number}</span>
                      </label>
                      <select
                        className={choice}
                        id={inputId}
                        disabled={disabled}
                        value={sample.expected === undefined ? '' : String(sample.expected)}
                        onChange={(event) => {
                          const next = event.target.value
                          actions.expect(index, next === '' ? undefined : next === 'true')
                        }}
                      >
                        <option value="">{t('aiRules.unset')}</option>
                        <option value="true">{label(true)}</option>
                        <option value="false">{label(false)}</option>
                      </select>
                    </div>
                  ) : (
                    <p>
                      {t('aiRules.expected')}:{' '}
                      {sample.expected === undefined ? t('aiRules.unset') : label(sample.expected)}
                    </p>
                  )}
                  {prediction !== undefined && (
                    <p className="text-muted-foreground">
                      {t('aiRules.prediction')}: {label(prediction)}
                    </p>
                  )}
                  {result &&
                    (result.error ? (
                      <p className="text-destructive">
                        {t('aiRules.errors')}: <code>{result.error}</code>
                      </p>
                    ) : (
                      <>
                        <p>
                          {t('aiRules.actual')}: <strong>{label(result.matched)}</strong>
                        </p>
                        <p className="font-semibold">
                          {status === 'mismatch'
                            ? t('aiTask.ruleMismatch')
                            : status === 'ok'
                              ? t('aiRules.ok')
                              : t('aiRules.unset')}
                        </p>
                      </>
                    ))}
                  {actions && (
                    <div className="flex flex-wrap gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        className={trialButton}
                        disabled={disabled}
                        aria-label={t('aiRules.edit', { index: number })}
                        onClick={() => actions.edit(index)}
                      >
                        {t('common.edit')}
                      </Button>
                      {rows.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          className={trialButton}
                          disabled={disabled}
                          aria-label={t('aiRules.remove', { index: number })}
                          onClick={() => actions.remove(index)}
                        >
                          {t('common.delete')}
                        </Button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </>
  )
}
