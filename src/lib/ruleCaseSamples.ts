import { safePersist, safeRead, safeRemove } from '@/lib/storage'
import { type RuleCaseDraft, type RuleCaseScope, ruleCasesDraftSchema } from '@/types/ruleCases'
import { parseRulePreviewJson } from '@/types/rulePreview'

const number = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`
const comparator = '(?:<=|>=|==|!=|<|>)'
const threshold = new RegExp(
  String.raw`\bvalue\s*${comparator}\s*(${number})(?![.\w])|(?<![.\w])(${number})\s*${comparator}\s*value\b`,
  'g',
)

/** Illustrative synthetic inputs, not an expression parser or an expectation oracle. */
export function boundaryCases(match: string): RuleCaseDraft[] {
  const base = {
    driver: 'plc',
    device: 'line-1',
    group: 'process',
    tag: 'temperature',
    quality: 0,
    timestamp: '2026-01-01T00:00:00Z',
  }
  for (const field of ['driver', 'device', 'group', 'tag'] as const) {
    const literal = new RegExp(`\\b${field}\\s*==\\s*(["'])([^"'\\\\]{1,120})\\1`).exec(match)
    if (literal) base[field] = literal[2]
  }
  const values = new Set<number>()
  const centers = new Set<number>()
  for (const [, right, left] of match.matchAll(threshold)) {
    const token = right ?? left
    const center = Number(token)
    if (centers.has(center) || !Number.isFinite(center) || Math.abs(center) >= 2 ** 53) continue
    centers.add(center)
    const [mantissa, exponent = '0'] = token.toLowerCase().split('e')
    const places = (mantissa.split('.')[1]?.length ?? 0) - Number(exponent)
    const step = Math.max(10 ** -places, Math.abs(center) * Number.EPSILON, Number.MIN_VALUE)
    const adjust = (n: number) => (places >= 0 && places <= 100 ? Number(n.toFixed(places)) : n)
    for (const n of [adjust(center - step), center, adjust(center + step)]) {
      if (Number.isFinite(n)) values.add(n)
    }
    if (centers.size === 2) break
  }
  const binary = !values.size && /\bvalue\s*(?:==|!=)\s*(?:true|false)\b/.test(match)
  const inputs = binary ? [false, true] : values.size ? [...values] : [-1, 0, 1]
  const samples: RuleCaseDraft[] = inputs.map((value) => ({
    point: { ...base, type: binary ? 'bool' : 'float64', value },
  }))
  const reference = samples[1] ?? samples[0]
  for (const quality of [1, 2]) samples.push({ point: { ...reference.point, quality } })
  return samples
}

// Stable across expression edits; the payload excludes the expression, model reasoning and verdicts.
function key(scope: RuleCaseScope): string {
  return `corec:rule-cases:v1:${JSON.stringify([scope.instanceId, scope.connectionId, scope.rule])}`
}

export function readSamples(scope: RuleCaseScope): RuleCaseDraft[] | null {
  const stored = safeRead(key(scope))
  if (stored === null) return null
  return ruleCasesDraftSchema.parse(parseRulePreviewJson(stored)).cases
}

export function hasSamples(scope: RuleCaseScope): boolean {
  return safeRead(key(scope)) !== null
}

export function saveSamples(scope: RuleCaseScope, cases: RuleCaseDraft[]): boolean {
  const samples = cases.map(({ name, point, expected }) => ({ name, point, expected }))
  const serialized = JSON.stringify({ cases: samples })
  try {
    ruleCasesDraftSchema.parse(parseRulePreviewJson(serialized))
    return safePersist(key(scope), serialized)
  } catch {
    return false
  }
}

export function forgetSamples(scope: RuleCaseScope): boolean {
  safeRemove(key(scope))
  return !hasSamples(scope)
}
