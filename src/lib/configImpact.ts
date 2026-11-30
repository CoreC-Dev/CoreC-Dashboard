/**
 * lib/configImpact.ts — deterministic impact analysis for a config proposal.
 *
 * The model explains; this module computes. From the projection and the
 * proposal's change paths it derives which entities are touched, so the UI can
 * show "what else this touches" without trusting the model's own list.
 */
import type { ConfigProjection } from '@/types/api'
import type { ConfigProposal } from '@/types/configProposal'

export interface ImpactedEntity {
  kind: 'driver' | 'transport' | 'rule' | 'global'
  name: string
  why: string
}

type NamedEntity = { name: string }

function entityName(
  path: string,
  collection: string,
  entities?: NamedEntity[],
): string | undefined {
  const match = path.match(new RegExp(`^${collection}(?:\\.([^.\\[]+)|\\[(\\d+)\\])(?=\\.|\\[|$)`))
  if (!match) return undefined
  const candidate = match[1]
  if (candidate !== undefined) {
    if (entities?.some((entity) => entity.name === candidate)) return candidate
    if (/^(0|[1-9]\d*)$/.test(candidate)) return entities?.[Number(candidate)]?.name
    return candidate
  }
  return entities?.[Number(match[2])]?.name
}

/**
 * computeImpact lists the entities a proposal touches, derived from the change
 * paths themselves (drivers[a].… → driver a) plus the projection's references:
 * rules that match on tags of a changed driver, and drivers that publish
 * through a changed transport cannot be affected silently.
 */
export function computeImpact(
  projection: ConfigProjection | null,
  proposal: ConfigProposal,
): ImpactedEntity[] {
  const out = new Map<string, ImpactedEntity>()

  const add = (kind: ImpactedEntity['kind'], name: string, why: string) => {
    const key = `${kind}:${name}`
    if (!out.has(key)) out.set(key, { kind, name, why })
  }

  for (const change of proposal.changes) {
    const driver = entityName(change.path, 'drivers', projection?.drivers)
    if (driver) add('driver', driver, 'driver settings or tags change')
    const transport = entityName(change.path, 'transports', projection?.transports)
    if (transport) add('transport', transport, 'transport settings change')
    const rule = entityName(change.path, 'rules', projection?.rules)
    if (rule) add('rule', rule, 'rule definition change')
    if (change.path.startsWith('global.')) add('global', 'global', 'global settings change')
  }

  // Cross-references from the projection, not from the model's word.
  const changedDrivers = proposal.changes
    .map((change) => entityName(change.path, 'drivers', projection?.drivers))
    .filter((name): name is string => name !== undefined)
  if (projection) {
    for (const driver of new Set(changedDrivers)) {
      const tagNames = new Set(
        (projection.drivers ?? []).find((d) => d.name === driver)?.tags?.map((t) => t.name) ?? [],
      )
      for (const rule of projection.rules ?? []) {
        const matchExpr = rule.match ?? ''
        const referenced =
          matchExpr.includes(driver) || [...tagNames].some((tag) => matchExpr.includes(tag))
        const targetsDriver = [rule.target ?? '', ...(rule.targets ?? [])].some((t) =>
          t.includes(driver),
        )
        if (referenced || targetsDriver) {
          add(
            'rule',
            rule.name,
            `may reference driver ${driver}, its tags or targets; not a production simulation`,
          )
        }
      }
    }
    const changedTransports = new Set(
      proposal.changes
        .map((change) => entityName(change.path, 'transports', projection.transports))
        .filter((name): name is string => name !== undefined),
    )
    if (changedTransports.size > 0) {
      // Drivers do not name transports directly; the fallback chain on the
      // transport side is the projection-level hint about affected traffic.
      const transportsByName = new Map(
        (projection.transports ?? []).map((item) => [item.name, item]),
      )
      for (const changedName of changedTransports) {
        for (const rule of projection.rules ?? []) {
          if ([rule.target ?? '', ...(rule.targets ?? [])].includes(changedName)) {
            add('rule', rule.name, `targets transport ${changedName}`)
          }
        }
        const seen = new Set([changedName])
        let current = transportsByName.get(changedName)
        while (current?.fallback && !seen.has(current.fallback)) {
          const fallback = current.fallback
          seen.add(fallback)
          add('transport', fallback, `receives fallback traffic from ${changedName}`)
          current = transportsByName.get(fallback)
        }
      }
    }
  }

  return [...out.values()]
}
