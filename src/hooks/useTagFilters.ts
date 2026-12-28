import { useDeferredValue, useMemo, useState } from 'react'
import { type SetURLSearchParams, useSearchParams } from 'react-router-dom'
import type { QualityFilter } from '@/lib/tagExplorer'
import type { TagInventory } from '@/lib/tagInventory'
import { createTagChoices, createTagOrder, type TagSort } from '@/lib/tagOrder'
import type { DriverStatus } from '@/types/models'

const filterKeys = ['driver', 'device', 'group', 'tag', 'q', 'quality', 'stale']

export function useTagFilters() {
  const [params, setParams] = useSearchParams()
  return useMemo(() => tagFilters(params, setParams), [params, setParams])
}

function tagFilters(params: URLSearchParams, setParams: SetURLSearchParams) {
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
  tags: TagInventory,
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
  const [sort, setSort] = useState<TagSort>({ key: null, dir: 'asc' })
  const search = useDeferredValue(searchTerm)
  const choicesFor = useMemo(
    () => createTagChoices(drivers, selectedDriver),
    [drivers, selectedDriver],
  )
  const orderFor = useMemo(
    () =>
      createTagOrder({
        search,
        exactTag,
        selectedDriver,
        selectedDevice,
        selectedGroup,
        selectedQuality,
        staleOnly,
        sort,
      }),
    [
      search,
      exactTag,
      selectedDriver,
      selectedDevice,
      selectedGroup,
      selectedQuality,
      staleOnly,
      sort,
    ],
  )
  return {
    choices: choicesFor(tags),
    order: orderFor(tags),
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
