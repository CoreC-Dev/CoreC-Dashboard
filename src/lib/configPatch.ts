import type { ConfigProjection } from '@/types/api'
import type { ConfigProposal, PatchOutcome } from '@/types/configProposal'

const SECRET_PATH_PATTERN =
  /(secret|password|passwd|token|credential|api[-_]?key|private[-_]?key|auth|hmac|cookie|headers?|smtp[-_]?pass|passphrase)/i
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor'])
const INDEX = /^(0|[1-9]\d*)$/
const ROOTS = {
  driver: 'drivers',
  transport: 'transports',
  rule: 'rules',
  global: 'global',
} as const
const IDENTITY = ['name', 'id', 'type', 'address', 'device']

type Target = ConfigProposal['target']
type Change = { path: string; before?: unknown; after: unknown }
type Binding = { source: unknown; current: unknown; saved: unknown }
export type ProjectionProof = { source: ConfigProjection; current: ConfigProjection }
export type PatchConflict =
  | 'secret'
  | 'outside'
  | 'unsafe'
  | 'missing'
  | 'identity'
  | 'changed'
  | 'duplicate'
type Plan = { keys: string[]; identity: string; conflict?: undefined } | { conflict: PatchConflict }

const reasons: Record<PatchConflict, string> = {
  secret: 'secret path: ask the operator instead',
  outside: 'path is outside the proposal target',
  unsafe: 'proposal changes must replace one existing scalar with the same type',
  missing: 'target field does not exist in the projection or config',
  identity: 'target identity is missing, changed or ambiguous',
  changed: 'field changed since the proposal was generated',
  duplicate: 'multiple changes address the same field',
}

export function isSecretPath(path: string): boolean {
  return SECRET_PATH_PATTERN.test(path)
}

function scalar(value: unknown): boolean {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' &&
      Number.isFinite(value) &&
      Math.abs(value) <= Number.MAX_SAFE_INTEGER)
  )
}

export function isScalarProposalChange(change: { before?: unknown; after: unknown }): boolean {
  return (
    Object.hasOwn(change, 'before') &&
    scalar(change.before) &&
    scalar(change.after) &&
    typeof change.before === typeof change.after &&
    !Object.is(change.before, change.after)
  )
}

function parsePath(path: string) {
  if (!path || path.length > 512) return null
  const parts: (string | number)[] = []
  for (const part of path.split('.')) {
    const match = /^([A-Za-z0-9_-]+)(?:\[(0|[1-9]\d*)\])?$/.exec(part)
    if (!match || FORBIDDEN.has(match[1])) return null
    parts.push(match[1])
    if (match[2] !== undefined) parts.push(Number(match[2]))
  }
  return parts
}

function own(node: unknown, key: string): unknown {
  return node && typeof node === 'object' && Object.hasOwn(node, key)
    ? (node as Record<string, unknown>)[key]
    : undefined
}

function redacted(root: unknown, paths: string[]): boolean {
  const hidden = own(root, 'redacted')
  const dotted = (path: string) => path.replace(/\[([^\]]+)\]/g, '.$1')
  return (
    Array.isArray(hidden) &&
    hidden.some(
      (entry) =>
        typeof entry === 'string' &&
        paths.some((path) => `${dotted(path)}.`.startsWith(`${dotted(entry)}.`)),
    )
  )
}

// Settings are opaque. Only typed projection fields have different YAML spellings.
function yamlKey(target: Target, depth: number, key: string) {
  if (
    target.kind === 'global' ||
    (target.kind === 'transport' && depth === 2) ||
    (target.kind === 'rule' && key === 'tag_rename')
  )
    return key.replaceAll('_', '-')
  return key
}

/** Resolve an index only in the exact projection shown to the model. Every other
 * snapshot must independently contain exactly one matching identity. */
function planChange(working: unknown, target: Target, change: Change, binding: Binding): Plan {
  if (isSecretPath(change.path)) return { conflict: 'secret' }
  const parts = parsePath(change.path)
  const root = ROOTS[target.kind]
  if (
    !parts ||
    parts[0] !== root ||
    (target.kind === 'global' ? target.name !== 'global' || parts.length < 2 : parts.length < 3)
  )
    return { conflict: 'outside' }
  if (!isScalarProposalChange(change)) return { conflict: 'unsafe' }
  if (
    [change.before, change.after].some(
      (v) => typeof v === 'string' && /<secret:|<redacted>|\$\{/i.test(v),
    )
  )
    return { conflict: 'secret' }

  const { source, current, saved } = binding
  if (!source || !current || !saved || !working) return { conflict: 'missing' }
  let nodes: unknown[] = [source, current, saved, working]
  const keys: string[] = []
  const names: string[] = []
  const paths = [change.path]
  const namedKeys: string[] = []
  const sourceKeys: string[] = []
  const currentKeys: string[] = []
  for (const [depth, part] of parts.entries()) {
    const first = nodes[0]
    const entity = depth === 1 && target.kind !== 'global'
    if (Array.isArray(first)) {
      if (!nodes.every(Array.isArray) || depth === parts.length - 1) return { conflict: 'identity' }
      const byName =
        typeof part === 'string' ? first.find((v) => own(v, 'name') === part) : undefined
      if (
        typeof part === 'string' &&
        INDEX.test(part) &&
        byName &&
        first[Number(part)] &&
        first[Number(part)] !== byName
      )
        return { conflict: 'identity' }
      const item =
        byName ?? (typeof part === 'number' || INDEX.test(part) ? first[Number(part)] : undefined)
      const field = own(item, 'name') !== undefined ? 'name' : 'id'
      const id = own(item, field)
      if (entity && (field !== 'name' || id !== target.name)) return { conflict: 'outside' }
      if (typeof id !== 'string' || !id.trim()) return { conflict: 'identity' }
      if (
        target.kind === 'driver' &&
        depth === 3 &&
        parts[2] === 'tags' &&
        ['type', 'address'].some((key) => typeof own(item, key) !== 'string' || !own(item, key))
      )
        return { conflict: 'identity' }
      const indexes = nodes.map((array) => {
        const index = array.findIndex((v) => own(v, field) === id)
        return index < 0 || array.findIndex((v, i) => i !== index && own(v, field) === id) >= 0
          ? -1
          : index
      })
      if (indexes.includes(-1)) return { conflict: 'identity' }
      nodes = nodes.map((array, i) => array[indexes[i]])
      if (
        IDENTITY.some((key) => nodes.some((value) => !Object.is(own(value, key), own(item, key))))
      )
        return { conflict: 'identity' }
      names.push(
        `${id}${['type', 'address']
          .map((key) => own(item, key))
          .filter((v) => v !== undefined)
          .map((v) => ` · ${v}`)
          .join('')}`,
      )
      namedKeys.push(id)
      sourceKeys.push(String(indexes[0]))
      currentKeys.push(String(indexes[1]))
      keys.push(String(indexes[3]))
    } else {
      if (typeof part !== 'string' || nodes.some(Array.isArray)) return { conflict: 'missing' }
      if (entity && part !== target.name) return { conflict: 'outside' }
      if (depth === parts.length - 1 && ['name', 'id', 'type', 'device'].includes(part))
        return { conflict: 'identity' }
      const key = yamlKey(target, depth, part)
      nodes = nodes.map((node, i) => own(node, i < 2 ? part : key))
      if (nodes.includes(undefined)) return { conflict: 'missing' }
      namedKeys.push(part)
      sourceKeys.push(part)
      currentKeys.push(part)
      keys.push(key)
    }
  }
  paths.push(namedKeys.join('.'))
  for (const route of [sourceKeys, currentKeys]) {
    paths.push(route.join('.'), route.join('.').replace(/\.(\d+)(?=\.|$)/g, '[$1]'))
    if (target.kind !== 'global')
      paths.push(
        `${root}[${target.name}].${route.slice(2).join('.')}`,
        `${root}.${target.name}.${route.slice(2).join('.')}`,
      )
  }
  if (redacted(source, paths) || redacted(current, paths)) return { conflict: 'secret' }
  if (!nodes.every((value) => Object.is(value, change.before))) return { conflict: 'changed' }
  return { keys, identity: names.join(' / ') || target.name }
}

export function reviewProposalChanges(
  working: unknown,
  target: Target,
  changes: Change[],
  binding: Binding,
): Plan[] {
  if (!binding) return changes.map(() => ({ conflict: 'missing' }))
  const plans = changes.map((change) => planChange(working, target, change, binding))
  const seen = new Map<string, number>()
  for (const [i, plan] of plans.entries()) {
    if (plan.conflict) continue
    const key = JSON.stringify(plan.keys)
    const first = seen.get(key)
    if (first !== undefined) plans[first] = plans[i] = { conflict: 'duplicate' }
    else seen.set(key, i)
  }
  return plans
}

// Copy the path too: a YAML alias must not change a second, unselected object.
function replace(node: unknown, keys: string[], value: unknown): unknown {
  if (!keys.length) return value
  const [key, ...rest] = keys
  const copy = Array.isArray(node) ? [...node] : { ...(node as Record<string, unknown>) }
  ;(copy as Record<string, unknown>)[key] = replace(own(node, key), rest, value)
  return copy
}

export interface PatchResult {
  config: unknown
  outcomes: PatchOutcome[]
}

export function applyProposalChanges(
  root: unknown,
  target: Target,
  changes: Change[],
  binding: Binding,
): PatchResult {
  let config = structuredClone(root)
  const plans = reviewProposalChanges(root, target, changes, binding)
  const outcomes = changes.map(({ path, after }, i) => {
    const plan = plans[i]
    if (plan.conflict) return { path, applied: false, why: reasons[plan.conflict] }
    config = replace(config, plan.keys, after)
    return { path, applied: true }
  })
  return { config, outcomes }
}
