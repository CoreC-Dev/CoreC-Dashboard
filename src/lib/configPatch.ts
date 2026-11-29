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
  /(secret|password|passwd|token|credential|api[-_]?key|apikey|private[-_]?key|auth|hmac|cookie)/i

export interface PatchResult {
  /** The patched config (deep copy); null when nothing applied. */
  config: unknown | null
  outcomes: { path: string; applied: boolean; why?: string }[]
}

/** True when a change path must not be written, whatever the model said. */
export function isSecretPath(path: string): boolean {
  return SECRET_PATH_PATTERN.test(path)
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

/** Sets a dotted path (array indices as "[n]") on a deep copy of `root`. */
function setPath(root: unknown, path: string, value: unknown): boolean {
  const segments = path
    .split('.')
    .flatMap((seg) => {
      const m = seg.match(/^(.+?)\[(\d+)\]$/)
      return m ? [m[1], m[2]] : [seg]
    })
    .filter((s) => s.length > 0)

  let cursor: unknown = root
  for (let i = 0; i < segments.length - 1; i++) {
    const key = segments[i]
    const next = (cursor as Record<string, unknown>)[key]
    if (next === undefined || next === null || typeof next !== 'object') return false
    cursor = next
  }
  const last = segments[segments.length - 1]
  const holder = cursor as Record<string, unknown>
  if (typeof holder !== 'object' || holder === null) return false
  holder[last] = value
  return true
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
    const applied = setPath(config, change.path, change.after)
    outcomes.push({
      path: change.path,
      applied,
      ...(applied ? {} : { why: 'parent path does not exist in the working config' }),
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
