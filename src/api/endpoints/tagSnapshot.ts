import { getActiveConnection } from '@/api/activeConnection'
import { ApiError, apiRequest } from '@/api/client'
import { tagKey } from '@/lib/tagExplorer'
import { legacyTagsSchema, type TagSnapshot, tagSnapshotSchema } from '@/types/tagSnapshot'

export async function getTagSnapshot(driver = ''): Promise<TagSnapshot> {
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
    raw = await apiRequest<unknown>(`/tags/snapshot${suffix}`)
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
  const snapshot = tagSnapshotSchema.parse(raw)
  if (snapshot.scope.driver !== driver) throw new Error('Unexpected tag snapshot scope')
  const seen = new Set<string>()
  for (const point of snapshot.points) {
    if (driver && point.driver !== driver) throw new Error('Point outside tag snapshot scope')
    const key = tagKey(point)
    if (seen.has(key)) throw new Error('Duplicate point in tag snapshot')
    seen.add(key)
  }
  return { ...snapshot, startedAt }
}
