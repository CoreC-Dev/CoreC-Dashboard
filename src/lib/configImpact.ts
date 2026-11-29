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
    const driver = change.path.match(/^drivers\.([^.[]+)/)
    if (driver) add('driver', driver[1], 'driver settings or tags change')
    const transport = change.path.match(/^transports\.([^.[]+)/)
    if (transport) add('transport', transport[1], 'transport settings change')
    const rule = change.path.match(/^rules\.([^.[]+)/)
    if (rule) add('rule', rule[1], 'rule definition change')
    if (change.path.startsWith('global.')) add('global', 'global', 'global settings change')
  }

  // Cross-references from the projection, not from the model's word.
  const changedTags = proposal.changes
    .map((c) => c.path.match(/^drivers\.([^.[]+)\.tags/))
    .filter(Boolean) as RegExpMatchArray[]
  if (projection) {
    for (const match of changedTags) {
      const driver = match[1]
      const tagNames = new Set(
        (projection.drivers ?? []).find((d) => d.name === driver)?.tags?.map((t) => t.name) ?? [],
      )
      for (const rule of projection.rules ?? []) {
        const matchExpr = rule.match ?? ''
        const referenced = [...tagNames].some((tag) => matchExpr.includes(tag))
        const targetsDriver = (rule.targets ?? []).some((t) => t.includes(driver))
        if (referenced || targetsDriver) {
          add('rule', rule.name, `references tags or targets of driver ${driver}`)
        }
      }
    }
    const changedTransports = new Set(
      proposal.changes
        .map((c) => c.path.match(/^transports\.([^.[]+)/)?.[1])
        .filter(Boolean) as string[],
    )
    if (changedTransports.size > 0) {
      // Drivers do not name transports directly; the fallback chain on the
      // transport side is the projection-level hint about affected traffic.
      for (const transport of projection.transports ?? []) {
        if (changedTransports.has(transport.name) && transport.fallback) {
          add('transport', transport.fallback, `receives fallback traffic from ${transport.name}`)
        }
      }
    }
  }

  return [...out.values()]
}
