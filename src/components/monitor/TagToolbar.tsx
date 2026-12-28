import { RefreshCw, Search, X } from 'lucide-react'
import { memo, useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import type { QualityFilter } from '@/lib/tagExplorer'

interface TagToolbarProps {
  searchTerm: string
  exactTag: boolean
  onSearchChange: (value: string) => void
  selectedDriver: string
  onDriverChange: (value: string) => void
  selectedDevice: string | null
  onDeviceChange: (value: string | null) => void
  selectedGroup: string
  onGroupChange: (value: string) => void
  selectedQuality: QualityFilter
  onQualityChange: (value: QualityFilter) => void
  staleOnly: boolean
  onStaleOnlyChange: (value: boolean) => void
  drivers: string[]
  devices: string[]
  uniqueGroups: string[]
  filteredCount: number | null
  isFetching: boolean
  onRefresh: () => void
  onClearFilters: () => void
}

const selectClass =
  'min-h-10 min-w-0 max-w-full grow rounded-md border border-input bg-card px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring'

function NameFilter({
  label,
  all,
  names,
  selected,
  onChange,
}: {
  label: string
  all: string
  names: string[]
  selected: string | null
  onChange: (name: string | null) => void
}) {
  const { t } = useTranslation()
  const choices = selected !== null && !names.includes(selected) ? [selected, ...names] : names
  return (
    <select
      aria-label={label}
      className={selectClass}
      value={selected === null ? '' : `:${selected}`}
      onChange={(e) => onChange(e.target.value ? e.target.value.slice(1) : null)}
    >
      <option value="">{all}</option>
      {choices.map((name) => (
        <option key={name} value={`:${name}`}>
          {name || t('tags.noDevice')}
        </option>
      ))}
    </select>
  )
}

export const TagToolbar = memo(function TagToolbar({
  searchTerm,
  exactTag,
  onSearchChange,
  selectedDriver,
  onDriverChange,
  selectedDevice,
  onDeviceChange,
  selectedGroup,
  onGroupChange,
  selectedQuality,
  onQualityChange,
  staleOnly,
  onStaleOnlyChange,
  drivers,
  devices,
  uniqueGroups,
  filteredCount,
  isFetching,
  onRefresh,
  onClearFilters,
}: TagToolbarProps) {
  const { t } = useTranslation()
  const staleId = useId()
  const qualities = {
    all: t('tags.allQualities'),
    good: t('common.good'),
    bad: t('common.bad'),
    uncertain: t('common.uncertain'),
  }
  const filters: { label: string; clear: () => void }[] = []
  if (searchTerm)
    filters.push({
      label: `${t(exactTag ? 'common.tag' : 'common.search')} “${searchTerm}”`,
      clear: () => onSearchChange(''),
    })
  if (selectedDriver)
    filters.push({
      label: `${t('common.driver')}: ${selectedDriver}`,
      clear: () => onDriverChange(''),
    })
  if (selectedDevice !== null)
    filters.push({
      label: `${t('common.device')}: ${selectedDevice || t('tags.noDevice')}`,
      clear: () => onDeviceChange(null),
    })
  if (selectedGroup)
    filters.push({
      label: `${t('common.group')}: ${selectedGroup}`,
      clear: () => onGroupChange(''),
    })
  if (selectedQuality !== 'all')
    filters.push({
      label: `${t('common.quality')}: ${qualities[selectedQuality]}`,
      clear: () => onQualityChange('all'),
    })
  if (staleOnly) filters.push({ label: t('tags.staleOnly'), clear: () => onStaleOnlyChange(false) })

  return (
    <Card className="min-w-0 border-border bg-card">
      <CardContent className="flex min-w-0 flex-wrap items-center gap-2 p-3 [overflow-wrap:anywhere]">
        <div className="relative min-w-0 grow basis-48">
          <Search aria-hidden className="absolute left-3 top-3 size-4 text-muted-foreground" />
          <Input
            aria-label={t('tags.search')}
            placeholder={t('common.search')}
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            className="h-10 pl-9 text-sm"
          />
        </div>
        <NameFilter
          label={t('common.driver')}
          all={t('tags.allDrivers')}
          names={drivers}
          selected={selectedDriver || null}
          onChange={(value) => onDriverChange(value ?? '')}
        />
        {(devices.some(Boolean) || selectedDevice !== null) && (
          <NameFilter
            label={t('common.device')}
            all={t('tags.allDevices')}
            names={devices}
            selected={selectedDevice}
            onChange={onDeviceChange}
          />
        )}
        <NameFilter
          label={t('common.group')}
          all={t('tags.allGroups')}
          names={uniqueGroups}
          selected={selectedGroup || null}
          onChange={(value) => onGroupChange(value ?? '')}
        />
        <select
          aria-label={t('tags.qualityFilter')}
          value={selectedQuality}
          className={selectClass}
          onChange={(e) => onQualityChange(e.target.value as QualityFilter)}
        >
          {Object.entries(qualities).map(([quality, label]) => (
            <option key={quality} value={quality}>
              {label}
            </option>
          ))}
        </select>
        <div className="flex min-h-10 items-center gap-2">
          <Checkbox
            id={staleId}
            checked={staleOnly}
            onCheckedChange={(checked) => onStaleOnlyChange(checked === true)}
          />
          <label htmlFor={staleId} className="cursor-pointer py-2 text-sm">
            {t('tags.staleOnly')}
          </label>
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-2 text-sm">
          <span className="tabular-nums">
            {filteredCount === null
              ? t('tags.countUnknown')
              : t('tags.total', { count: filteredCount })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={isFetching}
            className="h-auto min-h-10 max-w-full whitespace-normal"
          >
            <RefreshCw
              aria-hidden
              className={`mr-1.5 size-3.5 shrink-0 ${isFetching ? 'animate-spin' : ''}`}
            />
            {t('common.refresh')}
          </Button>
        </div>
        {filters.length > 0 && (
          <div className="flex min-w-0 basis-full flex-wrap items-center gap-1.5 text-xs">
            {filters.map(({ label, clear }) => (
              <button
                key={label}
                type="button"
                onClick={clear}
                aria-label={t('tags.removeFilter', { label })}
                className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-xl border bg-muted/60 px-2 text-left focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 whitespace-pre-wrap">{label}</span>
                <X aria-hidden className="size-4 shrink-0" />
              </button>
            ))}
            {filteredCount !== 0 && (
              <button
                type="button"
                onClick={onClearFilters}
                className="min-h-9 px-2 underline underline-offset-2"
              >
                {t('tags.clearFilters')}
              </button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
})
