import { groupName, orderedRules, ruleOutlets } from '@/lib/ruleDependencies'
import type { PreviewDataPointInput, RulesPreviewResult } from '@/types/api'
import type { CoreCConfig, RuleConfig } from '@/types/config'

/** Numeric transform subset: no JavaScript evaluation and no user-supplied regexes. */
function arithmetic(source: string, value: number): number | undefined {
  if (source.length > 2048) return
  const tokens = source.match(/value|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\S/g) ?? []
  if (tokens.length > 256) return
  let index = 0
  function atom(): number {
    const token = tokens[index++]
    if (token === 'value') return value
    if (token === '-') return -atom()
    if (token === '(') {
      const result = sum()
      return tokens[index++] === ')' ? result : Number.NaN
    }
    return Number(token)
  }
  function product(): number {
    let result = atom()
    while (tokens[index] === '*' || tokens[index] === '/') {
      result = tokens[index++] === '*' ? result * atom() : result / atom()
    }
    return result
  }
  function sum(): number {
    let result = product()
    while (tokens[index] === '+' || tokens[index] === '-') {
      result = tokens[index++] === '+' ? result + product() : result - product()
    }
    return result
  }
  const result = sum()
  return index === tokens.length && Number.isFinite(result) ? result : undefined
}

interface FlowStep {
  rule: RuleConfig
  status: 'disabled' | 'miss' | 'hit' | 'unknown' | 'skipped'
  output?: Pick<PreviewDataPointInput, 'tag' | 'value'>
  transform?: 'applied' | 'unchanged' | 'uncertain'
  stop?: boolean
  detail?: string
  targets?: { name: string; missing: boolean; fallback?: string }[]
}

export interface RuleFlow {
  steps: FlowStep[]
  policy?: string
  recipients: string[]
  complete: boolean
}

type Evaluate = (match: string, point: PreviewDataPointInput) => Promise<RulesPreviewResult>

/** The scratch endpoint matches one original sample. Only action outputs accumulate. */
export async function previewRuleFlow(
  config: CoreCConfig,
  sample: PreviewDataPointInput,
  evaluate: Evaluate,
  disabled: ReadonlySet<string> = new Set(),
): Promise<RuleFlow> {
  const policy = sample.quality === 1 ? config.global?.engine?.['on-bad-quality'] : undefined
  const flow: RuleFlow = { steps: [], recipients: [], policy, complete: true }
  const original = policy === 'mark-and-publish' ? { ...sample, value: null } : sample
  const sinks = new Map(config.transports?.map((sink) => [sink.name, sink]))
  const results = new Map<string, boolean>()
  let requests = 0
  async function test(match: string, depth = 0): Promise<boolean | undefined> {
    if (depth > 32 || /^RULE-SET:/i.test(match.trim())) return
    if (results.has(match)) return results.get(match)
    const group = groupName(match)
    if (group !== undefined) {
      const members = config['rule-groups']?.[group]
      if (!Array.isArray(members)) return
      for (const member of orderedRules(members)) {
        const hit = await test(member.match, depth + 1)
        if (hit === undefined) return
        if (hit) {
          results.set(match, true)
          return true
        }
      }
      results.set(match, false)
      return false
    }
    if (++requests > 100) return
    const result = await evaluate(match, original)
    if (result.outcome === 'error') throw new Error(result.error)
    results.set(match, result.matched)
    return result.matched
  }

  let output: FlowStep['output'] = { tag: original.tag, value: original.value }
  let stopped = policy === 'drop'
  for (const rule of orderedRules(config.rules ?? [])) {
    const step: FlowStep = { rule, status: 'skipped' }
    flow.steps.push(step)
    if (disabled.has(rule.name)) {
      step.status = 'disabled'
      continue
    }
    if (stopped) continue
    let matched: boolean | undefined
    try {
      matched = await test(rule.match)
    } catch (err) {
      step.detail = err instanceof Error ? err.message : String(err)
    }
    if (matched === undefined) {
      step.status = 'unknown'
      flow.complete = false
      stopped = true
      continue
    }
    if (!matched) {
      step.status = 'miss'
      continue
    }
    step.status = 'hit'
    step.stop = stopped = !rule.continue || rule.action === 'drop'
    if (rule.action === 'transform') {
      const transform = rule.transform
      if (groupName(rule.match) !== undefined || !transform || typeof output?.value !== 'number') {
        step.transform = 'unchanged'
      } else {
        const value = arithmetic(transform.expression, output.value)
        if (value === undefined) {
          step.transform = 'uncertain'
          output = undefined
        } else {
          step.transform = 'applied'
          output = { tag: transform['tag-rename'] || output.tag, value }
        }
      }
    }
    step.output = output
    step.targets = ruleOutlets(rule).map((name) => {
      const sink = sinks.get(name)
      if (sink) flow.recipients.push(name)
      return { name, missing: !sink, fallback: sink?.fallback }
    })
  }
  return flow
}
