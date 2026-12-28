import { getActiveConnection } from '@/api/activeConnection'
import { ApiError, apiRequest } from '@/api/client'
import { tagKey } from '@/lib/tagExplorer'
import {
  legacyTagsSchema,
  pointListSchema,
  type TagSnapshot,
  tagSnapshotSchema,
} from '@/types/tagSnapshot'

export async function getTagSnapshot(driver = ''): Promise<TagSnapshot> {
  const { raw, startedAt } = await fetchPoints(driver, false)
  const snapshot = tagSnapshotSchema.parse(raw)
  verifyScope(driver, snapshot.scope.driver, snapshot.points)
  return { ...snapshot, startedAt }
}

/** Never pass the list to a write check, a filtered search or live reconciliation. */
export async function getPointList(driver: string) {
  const { raw } = await fetchPoints(driver, true)
  if (
    raw &&
    typeof raw === 'object' &&
    ('items' in raw || 'truncated' in raw || 'matched' in raw)
  ) {
    const list = pointListSchema.parse(raw)
    verifyScope(driver, list.scope.driver, list.items)
    return { items: list.items, matched: list.matched, complete: !list.truncated }
  }
  // Hosts without the listing profile still return the original full/legacy response.
  const snapshot = tagSnapshotSchema.parse(raw)
  verifyScope(driver, snapshot.scope.driver, snapshot.points)
  return {
    items: snapshot.points,
    matched: snapshot.points.length,
    complete: snapshot.complete,
  }
}

async function fetchPoints(driver: string, list: boolean) {
  const conn = getActiveConnection()
  const sameConnection = () => {
    const active = getActiveConnection()
    return (
      conn !== null &&
      active?.instanceId === conn.instanceId &&
      active.baseUrl === conn.baseUrl &&
      active.useProxy === conn.useProxy &&
      active.secret === conn.secret
    )
  }
  const suffix = driver ? `?${new URLSearchParams({ driver })}` : ''
  const startedAt = performance.now()
  let raw: unknown
  try {
    raw = await apiRequest<unknown>(
      `/tags/snapshot${suffix}`,
      list ? { headers: { Accept: 'application/json; profile=corec-point-list' } } : undefined,
    )
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      (error.status !== 404 && error.status !== 501) ||
      !sameConnection()
    ) {
      throw error
    }
    // Name-keyed maps can seed the table but cannot prove an identity disappeared.
    const { tags } = legacyTagsSchema.parse(await apiRequest<unknown>(`/tags${suffix}`))
    raw = { scope: { driver }, complete: false, points: Object.values(tags ?? {}) }
  }
  if (!sameConnection()) throw new Error('Tag snapshot connection changed')
  return { raw, startedAt }
}

function verifyScope(driver: string, scope: string, points: TagSnapshot['points']) {
  if (scope !== driver) throw new Error('Unexpected tag snapshot scope')
  const seen = new Set<string>()
  for (const point of points) {
    if (driver && point.driver !== driver) throw new Error('Point outside tag snapshot scope')
    const key = tagKey(point)
    if (seen.has(key)) throw new Error('Duplicate point in tag snapshot')
    seen.add(key)
  }
}
