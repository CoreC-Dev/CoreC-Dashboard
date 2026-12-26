import { useDeferredValue, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { matchesQualityFilter, type QualityFilter } from '@/lib/tagExplorer'
import type { DataPoint, DriverStatus } from '@/types/models'

const filterKeys = ['driver', 'device', 'group', 'tag', 'q', 'quality', 'stale']

export function useTagFilters() {
  const [params, setParams] = useSearchParams()
  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) next.delete(key)
      else next.set(key, value)
    }
    setParams(next, { replace: true })
  }
  const quality = params.get('quality')
  const selectedQuality: QualityFilter =
    quality === 'bad' || quality === 'good' || quality === 'uncertain' ? quality : 'all'
  const exactTag = !!params.get('tag')
  const searchTerm = (exactTag ? params.get('tag') : params.get('q')) ?? ''
  const selectedDriver = params.get('driver') ?? ''
  const selectedDevice = params.get('device')
  const selectedGroup = params.get('group') ?? ''
  const staleOnly = params.get('stale') === '1'
  const onClearFilters = () => update(Object.fromEntries(filterKeys.map((key) => [key, null])))
  return {
    searchTerm,
    exactTag,
    selectedDriver,
    selectedDevice,
    selectedGroup,
    selectedQuality,
    staleOnly,
    onSearchChange: (value: string) => update({ tag: null, q: value || null }),
    onDriverChange: (driver: string) => update({ driver: driver || null }),
    onDeviceChange: (device: string | null) => update({ device }),
    onGroupChange: (group: string) => update({ group: group || null }),
    onQualityChange: (value: QualityFilter) => update({ quality: value === 'all' ? null : value }),
    onStaleOnlyChange: (value: boolean) => update({ stale: value ? '1' : null }),
    onClearFilters,
  }
}

export function useFilteredTags(
  tagMap: Record<string, DataPoint>,
  drivers: DriverStatus[],
  filters: ReturnType<typeof useTagFilters>,
) {
  const {
    searchTerm,
    exactTag,
    selectedDriver,
    selectedDevice,
    selectedGroup,
    selectedQuality,
    staleOnly,
  } = filters
  const [sort, setSort] = useState<{ key: 'tag' | 'timestamp' | null; dir: 'asc' | 'desc' }>({
    key: null,
    dir: 'asc',
  })
  const deferredMap = useDeferredValue(tagMap)
  const search = useDeferredValue(searchTerm)
  const list = useMemo(() => Object.values(deferredMap), [deferredMap])
  const choices = useMemo(() => {
    const names = new Set(drivers.map((d) => d.name))
    const devices = new Set<string>()
    const groups = new Set<string>()
    for (const point of list) {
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
  }, [list, drivers, selectedDriver])
  const filteredTags = useMemo(() => {
    const term = search.toLowerCase()
    const filtered = list.filter((pt) => {
      if (selectedDriver && pt.driver !== selectedDriver) return false
      if (selectedDevice !== null && (pt.device ?? '') !== selectedDevice) return false
      if (selectedGroup && pt.group !== selectedGroup) return false
      if (!matchesQualityFilter(pt, selectedQuality, staleOnly)) return false
      if (exactTag) return pt.tag === search
      return (
        !term ||
        [pt.tag, pt.driver, pt.device, pt.group].some((name) => name?.toLowerCase().includes(term))
      )
    })
    if (!sort.key) return filtered
    return filtered.sort((a, b) => {
      const cmp =
        sort.key === 'tag'
          ? a.tag.localeCompare(b.tag)
          : Date.parse(a.timestamp) - Date.parse(b.timestamp)
      return sort.dir === 'asc' ? cmp : -cmp
    })
  }, [
    list,
    search,
    exactTag,
    selectedDriver,
    selectedDevice,
    selectedGroup,
    selectedQuality,
    staleOnly,
    sort,
  ])
  return {
    choices,
    filteredTags,
    hasActiveFilters:
      !!searchTerm ||
      !!selectedDriver ||
      selectedDevice !== null ||
      !!selectedGroup ||
      selectedQuality !== 'all' ||
      staleOnly,
    sortKey: sort.key,
    sortDir: sort.dir,
    onToggleSort: (key: 'tag' | 'timestamp') =>
      setSort((prev) => ({ key, dir: prev.key === key && prev.dir === 'asc' ? 'desc' : 'asc' })),
  }
}
