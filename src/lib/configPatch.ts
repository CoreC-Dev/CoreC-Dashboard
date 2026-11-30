/**
 * lib/configPatch.ts — field-level application of a config proposal.
 *
 * A proposal names dotted paths into the configuration. This module is the
 * only place that turns those paths into edits, and it refuses paths that
 * look like credentials: a model may suggest "ask the operator for the
 * password", never write one.
 */

/** Path fragments that must never be written by a proposal. */
const SECRET_PATH_PATTERN =
  /(secret|password|passwd|token|credential|api[-_]?key|apikey|private[-_]?key|auth|hmac|cookie|headers?)/i
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])
const ROOTS_BY_TARGET = {
  driver: 'drivers',
  transport: 'transports',
  rule: 'rules',
  global: 'global',
} as const

type ConfigTarget = { kind: keyof typeof ROOTS_BY_TARGET; name: string }
type ConfigChange = { path: string; before?: unknown; after: unknown }

export interface PatchResult {
  /** The patched config (deep copy); null when nothing applied. */
  config: unknown | null
  outcomes: { path: string; applied: boolean; why?: string }[]
}

/** True when a change path must not be written, whatever the model said. */
export function isSecretPath(path: string): boolean {
  return SECRET_PATH_PATTERN.test(path)
}

/** Proposal changes must compare and replace one existing JSON scalar leaf. */
export function isScalarProposalChange(change: { before?: unknown; after: unknown }): boolean {
  const isScalar = (value: unknown) =>
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  return Object.hasOwn(change, 'before') && isScalar(change.before) && isScalar(change.after)
}

/** validateChanges filters a proposal's changes into writable and refused. */
export function validateChanges<T extends { path: string }>(
  changes: T[],
): { writable: T[]; refused: T[] } {
  const writable: T[] = []
  const refused: T[] = []
  for (const change of changes) {
    if (isSecretPath(change.path)) refused.push(change)
    else writable.push(change)
  }
  return { writable, refused }
}

/** Parse only ordinary dotted paths and array-index segments. */
function parsePath(path: string): string[] | null {
  if (!path || path.length > 512 || path.startsWith('.') || path.endsWith('.')) return null
  const parts = path.split('.')
  const segments: string[] = []
  for (const part of parts) {
    if (!part) return null
    const match = part.match(/^([A-Za-z0-9_-]+)(?:\[(0|[1-9]\d*)\])?$/)
    if (!match) return null
    for (const segment of [match[1], match[2]].filter(
      (item): item is string => item !== undefined,
    )) {
      if (FORBIDDEN_SEGMENTS.has(segment)) return null
      segments.push(segment)
    }
  }
  return segments
}

/** Resolve an existing path; named entities are supported in collection roots. */
function resolvePath(
  root: unknown,
  segments: string[],
): { parent: Record<string, unknown> | unknown[]; key: string } | null {
  let cursor: unknown = root
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i]
    if (Array.isArray(cursor)) {
      const index = /^(0|[1-9]\d*)$/.test(segment)
        ? Number(segment)
        : cursor.findIndex(
            (item) =>
              item && typeof item === 'object' && (item as { name?: unknown }).name === segment,
          )
      if (index < 0 || index >= cursor.length) return null
      cursor = cursor[index]
    } else if (cursor && typeof cursor === 'object') {
      cursor = (cursor as Record<string, unknown>)[segment]
    } else {
      return null
    }
    if (cursor === undefined || cursor === null || typeof cursor !== 'object') return null
  }
  const key = segments.at(-1)
  if (!key || !cursor || typeof cursor !== 'object') return null
  if (Array.isArray(cursor)) {
    const index = /^(0|[1-9]\d*)$/.test(key) ? Number(key) : -1
    if (index < 0 || index >= cursor.length) return null
    return { parent: cursor, key: String(index) }
  }
  if (!Object.hasOwn(cursor, key)) return null
  return { parent: cursor as Record<string, unknown>, key }
}

function readResolved(root: unknown, segments: string[]): { exists: boolean; value?: unknown } {
  const location = resolvePath(root, segments)
  if (!location) return { exists: false }
  const value = Array.isArray(location.parent)
    ? location.parent[Number(location.key)]
    : location.parent[location.key]
  return { exists: true, value }
}

/** Sets an existing path on a deep copy; never creates parents or new keys. */
function setPath(root: unknown, segments: string[], value: unknown): boolean {
  const location = resolvePath(root, segments)
  if (!location) return false
  ;(location.parent as Record<string, unknown>)[location.key] = value
  return true
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const aKeys = Object.keys(a as object).sort()
  const bKeys = Object.keys(b as object).sort()
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (key, i) =>
        key === bKeys[i] &&
        sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  )
}

/** A path is writable only within the proposal's declared entity. */
function pathMatchesTarget(rootValue: unknown, segments: string[], target: ConfigTarget): boolean {
  const root = ROOTS_BY_TARGET[target.kind]
  if (segments[0] !== root) return false
  if (target.kind === 'global') return segments.length > 1 && target.name === 'global'
  if (segments.length <= 2) return false
  const collection =
    rootValue && typeof rootValue === 'object'
      ? (rootValue as Record<string, unknown>)[root]
      : undefined
  if (Array.isArray(collection) && /^(0|[1-9]\d*)$/.test(segments[1])) {
    const entity = collection[Number(segments[1])]
    return (
      !!entity && typeof entity === 'object' && (entity as { name?: unknown }).name === target.name
    )
  }
  return segments[1] === target.name
}

/** deepClone via structured clone, with a JSON fallback for plain configs. */
function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * applyChanges copies `root`, applies every writable change in order, and
 * reports each one. A change whose parent path does not exist is skipped with
 * a reason — the caller shows it instead of failing the whole draft.
 */
export function applyChanges(
  root: unknown,
  changes: { path: string; after: unknown }[],
): PatchResult {
  const { writable, refused } = validateChanges(changes)
  const config = deepClone(root)
  const outcomes: PatchResult['outcomes'] = []

  for (const change of writable) {
    const segments = parsePath(change.path)
    const applied = !!segments && setPath(config, segments, change.after)
    outcomes.push({
      path: change.path,
      applied,
      ...(applied
        ? {}
        : { why: 'invalid path or parent path does not exist in the working config' }),
    })
  }
  for (const change of refused) {
    outcomes.push({
      path: change.path,
      applied: false,
      why: 'secret path: ask the operator instead',
    })
  }
  return { config, outcomes }
}

/** Applies only existing, target-scoped changes whose before-values still match. */
export function applyProposalChanges(
  root: unknown,
  target: ConfigTarget,
  changes: ConfigChange[],
): PatchResult {
  const config = deepClone(root)
  const outcomes: PatchResult['outcomes'] = []
  for (const change of changes) {
    const segments = parsePath(change.path)
    if (isSecretPath(change.path)) {
      outcomes.push({
        path: change.path,
        applied: false,
        why: 'secret path: ask the operator instead',
      })
      continue
    }
    if (!segments || !pathMatchesTarget(config, segments, target)) {
      outcomes.push({
        path: change.path,
        applied: false,
        why: 'path is outside the proposal target',
      })
      continue
    }
    if (!isScalarProposalChange(change)) {
      outcomes.push({
        path: change.path,
        applied: false,
        why: 'proposal changes must target an existing scalar leaf; object and array changes are not allowed',
      })
      continue
    }
    const current = readResolved(config, segments)
    if (!current.exists) {
      outcomes.push({
        path: change.path,
        applied: false,
        why: 'target field does not exist in the working config',
      })
      continue
    }
    if (!sameValue(current.value, change.before)) {
      outcomes.push({
        path: change.path,
        applied: false,
        why: 'working field changed since the proposal was generated',
      })
      continue
    }
    const applied = setPath(config, segments, change.after)
    outcomes.push({
      path: change.path,
      applied,
      ...(applied ? {} : { why: 'target field does not exist in the working config' }),
    })
  }
  return { config, outcomes }
}
