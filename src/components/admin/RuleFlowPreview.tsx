import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import { postRulesPreview } from '@/api/endpoints'
import { Button } from '@/components/ui/button'
import { previewRuleFlow, type RuleFlow } from '@/lib/ruleFlow'
import type { PreviewDataPointInput } from '@/types/api'
import type { CoreCConfig } from '@/types/config'

export interface FlowInput {
  config: CoreCConfig
  disabled?: string[]
}

export function RuleFlowPreview({
  config,
  disabled,
  point,
}: FlowInput & { point: Omit<PreviewDataPointInput, 'timestamp'> }) {
  const { t } = useTranslation()
  const [result, setResult] = useState<RuleFlow>()
  const [pending, setPending] = useState(false)
  const runId = useRef(0)
  const key = JSON.stringify([
    getConnectionGeneration(),
    point,
    config.rules,
    config['rule-groups'],
    config.global?.engine?.['on-bad-quality'],
    config.transports?.map(({ name, fallback }) => [name, fallback]),
    disabled,
  ])
  const [tested, setTested] = useState('')
  useEffect(() => {
    setTested(key)
    setPending(false)
    setResult(undefined)
    return () => {
      runId.current++
    }
  }, [key])
  async function run() {
    const id = ++runId.current
    const generation = getConnectionGeneration()
    const current = () => id === runId.current && generation === getConnectionGeneration()
    setResult(undefined)
    setPending(true)
    const flow = await previewRuleFlow(
      config,
      { ...point, timestamp: new Date().toISOString() },
      (match, sample) => {
        if (!current()) throw new Error('cancelled')
        return postRulesPreview(match, sample)
      },
      new Set(disabled),
    )
    if (current()) {
      setResult(flow)
      setPending(false)
    }
  }
  return (
    <div className="space-y-2 text-xs">
      {!disabled && <p className="text-muted-foreground">{t('ruleFlow.unavailable')}</p>}
      <p className="text-muted-foreground">{t('ruleFlow.scope')}</p>
      <Button type="button" size="sm" variant="outline" onClick={run} disabled={pending}>
        {t(pending ? 'common.loading' : 'ruleFlow.run')}
      </Button>
      <div aria-live="polite" className="space-y-2 break-words">
        {result && tested === key && (
          <>
            {result.policy && (
              <p>
                {t('ruleFlow.policy')}: {result.policy}
              </p>
            )}
            <ol className="space-y-1.5">
              {result.steps.map(({ rule, status, output, transform, stop, detail, targets }) => (
                <li key={rule.name} className="rounded border p-2">
                  <strong>
                    #{rule.priority ?? 0} {rule.name}
                  </strong>{' '}
                  · {t(`ruleFlow.${status}`)}
                  {status === 'hit' && (
                    <>
                      {' → '}
                      {rule.action}
                      {transform && <> · {t(`ruleFlow.${transform}`)}</>}
                      {output && rule.action !== 'drop' && (
                        <code>
                          {' '}
                          {output.tag} = {String(output.value)}
                        </code>
                      )}
                      {' → '}
                      {t(stop ? 'ruleFlow.stop' : 'ruleFlow.continue')}
                      {targets?.map(({ name, fallback, missing }, i) => (
                        <div
                          key={`${i}-${name}`}
                          className={missing ? 'text-destructive' : 'font-medium'}
                        >
                          → {name} {missing && t('ruleFlow.missing')}{' '}
                          {fallback && `(${t('ruleFlow.fallback')}: ${fallback})`}
                        </div>
                      ))}
                    </>
                  )}
                  {detail && <p className="text-destructive">{detail}</p>}
                </li>
              ))}
            </ol>
            {!!result.recipients.length && (
              <p className="font-semibold">
                {t('ruleFlow.recipients')}: {result.recipients.join(', ')}
              </p>
            )}
            {!result.complete ? (
              <p className="font-semibold text-destructive">{t('ruleFlow.incomplete')}</p>
            ) : (
              !result.recipients.length && (
                <p className="rounded border border-destructive p-2 font-semibold text-destructive">
                  {t('ruleFlow.noOutlet')}
                </p>
              )
            )}
          </>
        )}
      </div>
    </div>
  )
}
