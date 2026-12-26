import {
  driverRelations,
  orderedRules,
  type Relation,
  type RuleSource,
  ruleOutlets,
} from '@/lib/ruleDependencies'
import type { CoreCConfig, RuleConfig } from '@/types/config'

export interface Reference {
  name: string
  action: string
  relation: Relation | 'direct' | 'fallback' | 'reference'
  targets: string[]
  fallbacks: string[]
}

export function dependencies(
  kind: 'drivers' | 'transports',
  name: string,
  config: CoreCConfig,
  rules: readonly RuleSource[] = config.rules ?? [],
): Reference[] {
  if (kind === 'drivers') {
    const driver = config.drivers?.find((d) => d.name === name) ?? { name }
    return driverRelations({
      driver,
      rules,
      groups: config['rule-groups'],
      transports: config.transports,
    }).map(({ rule, ...rest }) => ({ name: rule.name, action: rule.action, ...rest }))
  }
  const backupFor = new Set(
    config.transports?.filter((t) => t.fallback === name).map((t) => t.name),
  )
  const result: Reference[] = [...backupFor].map((source) => ({
    name: source,
    action: 'fallback',
    relation: 'fallback',
    targets: [name],
    fallbacks: [],
  }))
  for (const rule of orderedRules(rules)) {
    const targets = ruleOutlets(rule)
    const direct = targets.includes(name)
    const via = targets.filter((target) => backupFor.has(target))
    const dormant = !direct && (rule.target === name || rule.targets?.includes(name))
    if (!direct && !via.length && !dormant) continue
    result.push({
      name: rule.name,
      action: rule.action,
      relation: rule.disabled
        ? 'disabled'
        : direct
          ? 'direct'
          : via.length
            ? 'fallback'
            : 'reference',
      targets: direct ? targets : via,
      fallbacks: via.length ? [name] : [],
    })
  }
  for (const [group, members] of Object.entries(config['rule-groups'] ?? {})) {
    for (const member of members) {
      if (member.target === name || member.targets?.includes(name)) {
        result.push({
          name: `${group}/${member.name}`,
          action: member.action,
          relation: 'reference',
          targets: [name],
          fallbacks: [],
        })
      }
    }
  }
  return result
}

/** Exclude candidates that would introduce a self-reference or a fallback cycle. */
export function replacementOptions(config: CoreCConfig, name: string): string[] {
  const fallback = new Map(config.transports?.map((t) => [t.name, t.fallback]))
  if (fallback.size !== config.transports?.length || !fallback.has(name)) return []
  return [...fallback.keys()].filter((candidate) => {
    const seen = new Set([name])
    let next: string | undefined = candidate
    while (next) {
      if (seen.has(next) || !fallback.has(next)) return false
      seen.add(next)
      next = fallback.get(next)
    }
    return !!candidate
  })
}

export function replaceTransport(
  config: CoreCConfig,
  name: string,
  replacement: string,
): CoreCConfig | null {
  if (!replacementOptions(config, name).includes(replacement)) return null
  function rewrite(rule: RuleConfig): RuleConfig {
    const next = { ...rule }
    if (rule.target === name) next.target = replacement
    if (rule.targets?.includes(name)) {
      next.targets = [
        ...new Set(rule.targets.map((target) => (target === name ? replacement : target))),
      ]
    }
    return next
  }
  const next: CoreCConfig = {
    ...config,
    transports: config.transports
      ?.filter((t) => t.name !== name)
      .map((t) => (t.fallback === name ? { ...t, fallback: replacement } : t)),
  }
  if (config.rules) next.rules = config.rules.map(rewrite)
  if (config['rule-groups'])
    next['rule-groups'] = Object.fromEntries(
      Object.entries(config['rule-groups']).map(([key, rules]) => [key, rules.map(rewrite)]),
    )
  return next
}
