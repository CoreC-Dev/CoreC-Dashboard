import { apiRequest } from '@/api/client'
import { getTagsCatalog } from '@/api/endpoints/tagCatalog'
import { getTagSnapshot } from '@/api/endpoints/tagSnapshot'
import { assertCurrentTarget, type WriteTarget } from '@/api/writeTarget'
import { expectedRaw, normalizeWriteCommand, WriteFailure, writeType } from '@/lib/writeValidation'
import type { DriversListResponse } from '@/types/api'
import { DATA_TYPES, type DataTypeString } from '@/types/config'
import type { DataPoint, DriverStatus, WriteCommand } from '@/types/models'
import type { TagCatalogResponse } from '@/types/tagCatalog'

export interface WriteDestination {
  driver: string
  device?: string
  tag: string
  type: DataTypeString
  route: 'driver-tag' | 'device-tag'
  revision: string
  address: string
  scale: number
  offset: number
  current?: DataPoint
}

export function canAddress(
  driver: DriverStatus,
): driver is DriverStatus & { write_revision: string } {
  return (
    typeof driver.write_revision === 'string' &&
    /^[\w.:-]{1,128}$/.test(driver.write_revision) &&
    driver.state === 2 &&
    driver.can_write === true &&
    (driver.write_route === 'driver-tag' || driver.write_route === 'device-tag')
  )
}

async function loadInventory(target: WriteTarget, driver: string) {
  const tags: TagCatalogResponse['tags'] = []
  let cursor: string | undefined
  let total: number | undefined
  do {
    assertCurrentTarget(target)
    const page = await getTagsCatalog({ driver, limit: 500, cursor })
    total ??= page.total
    tags.push(...page.tags)
    cursor = page.next_cursor
    if (page.total !== total || (cursor && (!page.tags.length || tags.length >= total)))
      throw new WriteFailure('unsent', 'cannotVerify')
  } while (cursor)
  if (tags.length !== total) throw new WriteFailure('unsent', 'cannotVerify')
  return tags
}

/** A lossless snapshot disambiguates devices; a catalog entry alone cannot address one. */
export async function loadDestinations(
  target: WriteTarget,
  driver = '',
): Promise<WriteDestination[]> {
  try {
    assertCurrentTarget(target)
    const [{ drivers }, snapshot, tags] = await Promise.all([
      apiRequest<DriversListResponse>('/drivers'),
      getTagSnapshot(driver),
      loadInventory(target, driver),
    ])
    assertCurrentTarget(target)
    if (!snapshot.complete) throw new WriteFailure('unsent', 'cannotVerify')
    const key = (name: string, tag: string) => JSON.stringify([name, tag])
    const points = new Map<string, DataPoint[]>()
    for (const point of snapshot.points) {
      const id = key(point.driver, point.tag)
      const matches = points.get(id) ?? []
      matches.push(point)
      points.set(id, matches)
    }
    const duplicates = new Set<string>()
    const seen = new Set<string>()
    for (const tag of tags) {
      const id = key(tag.driver, tag.name)
      if (seen.has(id)) duplicates.add(id)
      seen.add(id)
    }
    const options: WriteDestination[] = []
    for (const tag of tags) {
      const id = key(tag.driver, tag.name)
      const matches = drivers.filter((d) => d.name === tag.driver)
      const type = DATA_TYPES.find((dt) => dt === tag.type)
      if (
        duplicates.has(id) ||
        matches.length !== 1 ||
        !canAddress(matches[0]) ||
        !type ||
        (tag.protect && tag.protect !== 'write-only' && tag.protect !== 'read-write')
      )
        continue
      const candidates = points.get(id) ?? []
      const common = {
        driver: tag.driver,
        tag: tag.name,
        type,
        revision: matches[0].write_revision,
        address: tag.address,
        scale: tag.scale || 1,
        offset: tag.offset ?? 0,
      }
      if (matches[0].write_route === 'driver-tag') {
        const [current] = candidates
        if (
          candidates.length > 1 ||
          current?.device ||
          (current && current.type !== type) ||
          (!current && tag.protect !== 'write-only')
        )
          continue
        options.push({ ...common, route: 'driver-tag', current })
      } else {
        for (const current of candidates) {
          if (current.device?.trim() && current.type === type)
            options.push({ ...common, route: 'device-tag', device: current.device, current })
        }
      }
    }
    return options
  } catch (error) {
    assertCurrentTarget(target)
    if (error instanceof WriteFailure) throw error
    throw new WriteFailure('unsent', 'cannotVerify')
  }
}

interface Preview {
  readonly target: WriteTarget
  readonly destination: WriteDestination
  readonly raw: unknown
}

const previews = new WeakMap<WriteCommand, Preview>()
export const writePreview = (cmd: WriteCommand) => previews.get(cmd)

function resolve(cmd: WriteCommand, options: WriteDestination[]): WriteDestination {
  const match = options.find(
    (dest) => cmd.driver === dest.driver && cmd.tag === dest.tag && cmd.device === dest.device,
  )
  if (!match)
    throw new WriteFailure(
      'unsent',
      cmd.device || options.some((d) => d.driver === cmd.driver && d.tag === cmd.tag)
        ? 'ambiguous'
        : 'readOnly',
    )
  const type = writeType(cmd.type)
  // Scaled integer registers can receive fractional engineering input. The
  // command stays float64; the inverse must fit the actual register exactly.
  const scaledInteger =
    type === 'float64' &&
    !cmd.raw &&
    /^(?:u?int)/.test(match.type) &&
    (match.scale !== 1 || match.offset !== 0)
  if (match.type !== type && !scaledInteger) throw new WriteFailure('unsent', 'routeChanged')
  return match
}

export async function prepareWrites(
  commands: readonly WriteCommand[],
  target: WriteTarget,
): Promise<readonly WriteCommand[]> {
  if (!commands.length) throw new WriteFailure('unsent')
  const frozen = commands.map(normalizeWriteCommand)
  const [first] = frozen
  const options = await loadDestinations(
    target,
    frozen.every((c) => c.driver === first.driver) ? first.driver : '',
  )
  assertCurrentTarget(target)
  for (const cmd of frozen) {
    const dest = resolve(cmd, options)
    const raw = expectedRaw(cmd, dest.scale, dest.offset, dest.type)
    previews.set(cmd, Object.freeze({ target, destination: Object.freeze(dest), raw }))
  }
  return Object.freeze(frozen)
}

export async function prepareWrite(cmd: WriteCommand, target: WriteTarget): Promise<WriteCommand> {
  return (await prepareWrites([cmd], target))[0]
}

/** Re-resolve even after a long wait in confirmation or behind earlier rows. */
export async function recheckWrite(cmd: WriteCommand): Promise<void> {
  const preview = previews.get(cmd)
  if (!preview) throw new WriteFailure('unsent', 'cannotVerify')
  const dest = resolve(cmd, await loadDestinations(preview.target, cmd.driver))
  const was = preview.destination
  if (
    dest.revision !== was.revision ||
    dest.type !== was.type ||
    dest.address !== was.address ||
    dest.route !== was.route ||
    dest.scale !== was.scale ||
    dest.offset !== was.offset
  ) {
    throw new WriteFailure('unsent', 'routeChanged')
  }
}
