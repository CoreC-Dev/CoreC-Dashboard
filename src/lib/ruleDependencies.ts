import type { CoreCConfig, RuleConfig } from '@/types/config'

export type RuleSource = Pick<
  RuleConfig,
  'name' | 'match' | 'action' | 'priority' | 'continue' | 'target'
> & {
  targets?: string[] | null
  disabled?: boolean
  type?: string
}
export type DriverSource = {
  name: string
  tags?: readonly { name: string }[]
  'tags-file'?: string
}
type Groups = CoreCConfig['rule-groups']
export type Relation = 'required' | 'possible' | 'unknown' | 'disabled' | 'shadowed'
type Match = Exclude<Relation, 'disabled' | 'shadowed'> | 'none'

export function orderedRules<T extends RuleSource>(rules: readonly T[]): T[] {
  return [...rules].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))
}

/** targets wins over target. Drop never publishes, even with a configured reference. */
export function ruleOutlets(rule: RuleSource): string[] {
  if (rule.action === 'drop') return []
  if (rule.targets?.length) return rule.targets
  return rule.target ? [rule.target] : []
}

export function stopsWithoutOutlet(rule: RuleSource): boolean {
  return !rule.disabled && !rule.continue && rule.action !== 'drop' && !ruleOutlets(rule).length
}

export function groupName(match: string): string | undefined {
  return /^SUB-RULE:(.*)$/i.exec(match.trim())?.[1]
}

function combine(parts: Match[], and: boolean): Match {
  const decisive = and ? 'none' : 'required'
  if (parts.includes(decisive)) return decisive
  if (parts.includes('unknown')) return 'unknown'
  if (parts.includes('possible')) return 'possible'
  return and ? 'required' : 'none'
}

/** Only reason about literal predicates. CoreC evaluates regexes and dynamic expressions. */
function predicate(text: string, driver: DriverSource): Match {
  const clause =
    /^(driver|tag)\s*(==|!=|contains|prefix|suffix)\s*(?:'([^'\\]*)'|"([^"\\]*)")$/.exec(text)
  if (!clause) {
    return /^(value|quality|device|group|timestamp|type)\s*(?:==|!=|>=?|<=?|in\b|contains\b|prefix\b|suffix\b)/.test(
      text,
    )
      ? 'possible'
      : 'unknown'
  }
  const [, field, operator, single, double] = clause
  const literal = single ?? double
  const matches = (value: string) => {
    switch (operator) {
      case '==':
        return value === literal
      case '!=':
        return value !== literal
      case 'prefix':
        return value.startsWith(literal)
      case 'suffix':
        return value.endsWith(literal)
      default:
        return value.includes(literal)
    }
  }
  if (field === 'driver') return matches(driver.name) ? 'required' : 'none'
  if (driver.tags?.some((tag) => matches(tag.name))) return 'possible'
  return driver['tags-file'] || !driver.tags?.length ? 'unknown' : 'none'
}

/** Split only outer boolean operators, ignoring quoted strings and nested groups. */
function expression(text: string, driver: DriverSource, depth = 0): Match {
  if (depth > 32 || text.length > 8192 || text.includes('`')) return 'unknown'
  const parts: Match[] = []
  const terms: string[] = []
  let level = 0
  let start = 0
  let quote = ''
  let wrapped = text.startsWith('(')
  const walk = (part: string) => expression(part.trim(), driver, depth + 1)
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (c === '(') level++
    else if (c === ')') {
      if (--level < 0) return 'unknown'
      if (level === 0 && i < text.length - 1) wrapped = false
    } else if (level === 0 && (text.startsWith('||', i) || text.startsWith('&&', i))) {
      terms.push(text.slice(start, i))
      if (c === '|') parts.push(combine(terms.splice(0).map(walk), true))
      start = ++i + 1
    }
  }
  if (level || quote) return 'unknown'
  if (start) {
    terms.push(text.slice(start))
    parts.push(combine(terms.map(walk), true))
    return combine(parts, false)
  }
  if (wrapped) return walk(text.slice(1, -1))
  if (text.startsWith('!')) {
    const inner = walk(text.slice(1))
    return inner === 'required' ? 'none' : inner === 'none' ? 'required' : inner
  }
  return predicate(text, driver)
}

function sourceMatcher(driver: DriverSource, groups: Groups) {
  const cache = new Map<string, Match>()
  function match(text: string, depth = 0): Match {
    if (typeof text !== 'string' || !text || depth > 32) return 'unknown'
    const group = groupName(text)
    if (group === undefined) {
      if (/^ALL$/i.test(text)) return 'required'
      if (/^RULE-SET:/i.test(text.trim())) return 'unknown'
      return expression(text.trim(), driver)
    }
    const members = groups?.[group]
    if (!Array.isArray(members)) return 'unknown'
    const known = cache.get(group)
    if (known) return known
    cache.set(group, 'unknown')
    const result = combine(
      members.map((member) => match(member.match, depth + 1)),
      false,
    )
    cache.set(group, result)
    return result
  }
  return match
}

export interface DriverDependencyInput<T extends RuleSource = RuleConfig> {
  driver: DriverSource
  rules: readonly T[]
  groups?: Groups
  transports?: readonly { name: string; fallback?: string }[]
}

export function driverRelations<T extends RuleSource>({
  driver,
  rules,
  groups,
  transports,
}: DriverDependencyInput<T>) {
  const match = sourceMatcher(driver, groups)
  const sinks = new Map(transports?.map((t) => [t.name, t.fallback]))
  const edges: Array<{ rule: T; relation: Relation; targets: string[]; fallbacks: string[] }> = []
  let reached: Match = 'required'
  for (const rule of orderedRules(rules)) {
    const source = match(rule.match)
    if (source === 'none') continue
    const relation: Relation = rule.disabled
      ? 'disabled'
      : reached === 'none'
        ? 'shadowed'
        : source === 'unknown' || reached === 'unknown'
          ? 'unknown'
          : source === 'possible' || reached === 'possible'
            ? 'possible'
            : 'required'
    const targets = ruleOutlets(rule)
    const fallbacks = targets.flatMap((name) => sinks.get(name) || [])
    edges.push({ rule, relation, targets, fallbacks })
    if (!rule.disabled && reached !== 'none' && (!rule.continue || rule.action === 'drop')) {
      if (source === 'required') reached = 'none'
      else if (source === 'unknown' || reached === 'unknown') reached = 'unknown'
      else reached = 'possible'
    }
  }
  return edges
}

/** Runtime group/provider payloads contain a rule name, not the identifying expression. */
export function runtimeSources<T extends RuleSource>(
  rules: readonly T[],
  config: CoreCConfig | null,
): T[] {
  const configured = new Map(config?.rules?.map((r) => [r.name, r.match]))
  return rules.map((r) => {
    if (r.type === 'rule-set')
      return { ...r, match: configured.get(r.name)?.match(/^RULE-SET:.*/i)?.[0] ?? 'RULE-SET:?' }
    if (r.type === 'sub-rule')
      return { ...r, match: configured.get(r.name)?.match(/^SUB-RULE:.*/i)?.[0] ?? '' }
    return r
  })
}
