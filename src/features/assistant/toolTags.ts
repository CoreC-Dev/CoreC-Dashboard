import { getTagSnapshot } from '@/api/endpoints'
import type { DataPoint } from '@/types/models'

const MAX_LISTED_TAGS = 50

/** Match the point name, never a display label or a prefix-sharing neighbour. */
export function filterPoints<T>(
  entries: [string, T][],
  needle: string,
  exact: boolean,
): [string, T][] {
  if (!needle) return entries
  return entries.filter(([name]) => (exact ? name === needle : name.includes(needle)))
}

/** Missing optional filters must not turn malformed arguments into a wider query. */
export function filterArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (value === undefined) return ''
  if (typeof value !== 'string' || (value && !value.trim()))
    throw new Error(`invalid ${key} filter`)
  return value
}

export async function tagResults(args: Record<string, unknown>, exact: boolean) {
  const driver = filterArg(args, 'driver')
  const tag = filterArg(args, 'tag')
  if (exact && (!driver || !tag)) throw new Error('read_tag requires non-empty driver and tag')
  const device = filterArg(args, 'device')
  if (
    (args.device !== undefined && !device) ||
    Object.keys(args).some((key) => !['driver', 'device', 'tag'].includes(key))
  )
    throw new Error('Invalid point filter')
  const { points, complete } = await getTagSnapshot(driver)
  const entries = points
    .filter((p) => !device || p.device === device)
    .map((p): [string, DataPoint] => [p.tag, p])
  const matches = filterPoints(entries, tag, exact)
  const matched = matches.length
  if (exact && matched > 1)
    throw new Error('Ambiguous point: multiple devices match this driver and tag')
  const rows = matches.slice(0, MAX_LISTED_TAGS)
  if (
    rows.some(
      ([, p]) =>
        typeof p.value === 'number' &&
        (!Number.isFinite(p.value) ||
          (Number.isInteger(p.value) && !Number.isSafeInteger(p.value))),
    )
  )
    throw new Error('Point exceeds browser precision; use an exact source.')
  // Keep name keys for unique results. With duplicates every key includes the
  // full identity, so a point can never overwrite another point in the map.
  const unique = new Set(rows.map(([name]) => name)).size === rows.length
  const tags = Object.fromEntries(
    rows.map(([name, point]) => [
      unique ? name : JSON.stringify([point.driver, point.device ?? '', name]),
      point,
    ]),
  )
  const note = [
    !complete && 'partial snapshot; missing values are not proof of absence',
    matched > rows.length && `showing ${rows.length} of ${matched}; narrow by driver/tag`,
    !matched && `no cached values for ${driver}/${tag}`,
  ]
    .filter(Boolean)
    .join('; ')
  return {
    content: JSON.stringify({
      matched,
      returned: rows.length,
      complete,
      note: note || undefined,
      tags,
    }),
    summary: exact
      ? `${[driver, device, tag].filter(Boolean).join('/')}${matched ? '' : ': no such point in snapshot'}`
      : `${matched} tag(s)`,
    evidence:
      complete &&
      matched > 0 &&
      matched === rows.length &&
      !rows.some(([, p]) => p.is_stale || p.quality !== 0),
  }
}
