import { matchesQualityFilter, type QualityFilter } from '@/lib/tagExplorer'
import type { TagInventory } from '@/lib/tagInventory'
import { compareTagTimes, parseTagTime, type TagTime } from '@/lib/tagTime'
import type { DataPoint, DriverStatus } from '@/types/models'

export interface TagSort {
  key: 'tag' | 'timestamp' | null
  dir: 'asc' | 'desc'
}

interface TagQuery {
  search: string
  exactTag: boolean
  selectedDriver: string
  selectedDevice: string | null
  selectedGroup: string
  selectedQuality: QualityFilter
  staleOnly: boolean
  sort: TagSort
}

export function createTagChoices(drivers: DriverStatus[], selectedDriver: string) {
  function collect(tags: TagInventory) {
    const names = new Set(drivers.map((d) => d.name))
    const devices = new Set<string>()
    const groups = new Set<string>()
    for (const { point } of tags.readings) {
      names.add(point.driver)
      if (selectedDriver && selectedDriver !== point.driver) continue
      devices.add(point.device ?? '')
      if (point.group) groups.add(point.group)
    }
    return {
      drivers: [...names].sort(),
      devices: [...devices].sort(),
      uniqueGroups: [...groups].sort(),
    }
  }
  let cached: { version: symbol; choices: ReturnType<typeof collect> } | undefined
  return (tags: TagInventory) => {
    if (cached?.version !== tags.choicesVersion) {
      cached = { version: tags.choicesVersion, choices: collect(tags) }
    }
    return cached.choices
  }
}

interface TagOrder {
  tags: TagInventory
  order: number[]
  times?: TagTime[]
  hasInvalidTime: boolean
}

function lowerBound(order: number[], index: number, compare: (a: number, b: number) => number) {
  let lo = 0
  let hi = order.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (compare(order[mid], index) < 0) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** One selector per query. Positions are stable until a removal compacts the inventory. */
export function createTagOrder(query: TagQuery) {
  const { search, exactTag, selectedDriver, selectedDevice, selectedGroup, sort } = query
  const term = search.toLowerCase()
  const matches = (pt: DataPoint) => {
    if (selectedDriver && pt.driver !== selectedDriver) return false
    if (selectedDevice !== null && (pt.device ?? '') !== selectedDevice) return false
    if (selectedGroup && pt.group !== selectedGroup) return false
    if (!matchesQualityFilter(pt, query.selectedQuality, query.staleOnly)) return false
    if (exactTag) return pt.tag === search
    return (
      !term ||
      [pt.tag, pt.driver, pt.device, pt.group].some((name) => name?.toLowerCase().includes(term))
    )
  }
  const direction = sort.dir === 'asc' ? 1 : -1
  const compareNames = sort.key === 'tag' ? new Intl.Collator().compare : undefined
  function comparator({ tags, times }: TagOrder) {
    return (a: number, b: number) => {
      const cmp = times
        ? compareTagTimes(times[a], times[b])
        : (compareNames?.(tags.readings[a].point.tag, tags.readings[b].point.tag) ?? 0)
      return cmp === 0 ? a - b : cmp * direction
    }
  }

  function rebuild(tags: TagInventory): TagOrder {
    const order: number[] = []
    const times = sort.key === 'timestamp' ? new Array<TagTime>(tags.readings.length) : undefined
    let hasInvalidTime = false
    for (let i = 0; i < tags.readings.length; i++) {
      const { point } = tags.readings[i]
      if (!matches(point)) continue
      order.push(i)
      if (times) {
        times[i] = parseTagTime(point.timestamp)
        if (!Number.isFinite(times[i].millis)) hasInvalidTime = true
      }
    }
    const view = { tags, order, times, hasInvalidTime }
    if (sort.key) order.sort(comparator(view))
    return view
  }

  function advance(tags: TagInventory, previous: TagOrder): TagOrder {
    // Binary insertion requires a total order; unparseable times retain native sort semantics.
    if (tags.delta?.from !== previous.tags.version || previous.hasInvalidTime) return rebuild(tags)
    const next = { ...previous, tags }
    const compare = comparator(next)
    let moves = 0
    for (const index of tags.delta.changed) {
      const before = previous.tags.readings[index]?.point
      const after = tags.readings[index].point
      const wasVisible = !!before && matches(before)
      const visible = matches(after)
      if (!visible && !wasVisible) continue
      if (visible && wasVisible && (!next.times || before.timestamp === after.timestamp)) continue
      const oldRank = wasVisible ? lowerBound(next.order, index, compare) : -1
      if (next.times && visible) {
        const time = parseTagTime(after.timestamp)
        if (!Number.isFinite(time.millis)) return rebuild(tags)
        if (wasVisible && compareTagTimes(next.times[index], time) === 0) continue
        // Only order escapes the selector. Its private sort keys can advance in place after lookup.
        next.times[index] = time
      }
      if (
        visible &&
        wasVisible &&
        (oldRank === 0 || compare(next.order[oldRank - 1], index) < 0) &&
        (oldRank === next.order.length - 1 || compare(index, next.order[oldRank + 1]) < 0)
      )
        continue
      // Bound repeated array shifts on large snapshot replacements.
      if (++moves > 32) return rebuild(tags)
      if (next.order === previous.order) next.order = previous.order.slice()
      const { order } = next
      if (wasVisible) order.splice(oldRank, 1)
      if (visible) order.splice(lowerBound(order, index, compare), 0, index)
    }
    return next
  }

  let cached: TagOrder | undefined
  return (tags: TagInventory): readonly number[] => {
    if (cached?.tags !== tags) cached = cached ? advance(tags, cached) : rebuild(tags)
    return cached.order
  }
}
