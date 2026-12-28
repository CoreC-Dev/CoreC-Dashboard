import { getPointList, getTagSnapshot } from '@/api/endpoints'
import type { DataPoint } from '@/types/models'
import { POINT_LIST_LIMIT } from '@/types/tagSnapshot'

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
  const hasLimit = Object.hasOwn(args, 'limit')
  if (exact && hasLimit) throw new Error('read_tag does not accept limit')
  const limit = hasLimit ? args.limit : POINT_LIST_LIMIT
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > POINT_LIST_LIMIT
  )
    throw new Error(`list_tags limit must be an integer from 1 to ${POINT_LIST_LIMIT}`)
  if (
    (args.device !== undefined && !device) ||
    Object.keys(args).some((key) => !['driver', 'device', 'tag', 'limit'].includes(key))
  )
    throw new Error('Invalid point filter')
  const data = !tag && !device ? await getPointList(driver) : await getTagSnapshot(driver)
  const listed = 'items' in data
  const entries = (listed ? data.items : data.points)
    .filter((p) => !device || p.device === device)
    .map((p): [string, DataPoint] => [p.tag, p])
  const matches = filterPoints(entries, tag, exact)
  const matched = listed ? data.matched : matches.length
  if (exact && matched > 1)
    throw new Error('Ambiguous point: multiple devices match this driver and tag')
  const rows = matches.slice(0, limit)
  const complete = data.complete && matched === rows.length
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
    !data.complete && 'partial snapshot; missing values are not proof of absence',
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
    evidence: complete && matched > 0 && !rows.some(([, p]) => p.is_stale || p.quality !== 0),
  }
}
