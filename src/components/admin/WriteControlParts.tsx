import { type FocusEvent, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WriteDestination } from '@/api/writePreview'
import { Input } from '@/components/ui/input'
import { validateValue } from '@/lib/writeValidation'

interface TagComboboxProps {
  value: string
  onChange: (v: string) => void
  availableTags: { name: string; type: string }[]
  onTypeChange?: (type: string) => void
  placeholder?: string
  id?: string
  errorId?: string
}

export function TagCombobox({
  value,
  onChange,
  availableTags,
  onTypeChange,
  placeholder,
  id,
  errorId,
}: TagComboboxProps) {
  const [open, setOpen] = useState(false)
  const filtered = availableTags.filter((item) =>
    item.name.toLowerCase().includes(value.toLowerCase()),
  )
  const container = useRef<HTMLDivElement>(null)
  function onBlur(event: FocusEvent) {
    if (!container.current?.contains(event.relatedTarget)) setOpen(false)
  }
  return (
    <div className="relative" ref={container}>
      <Input
        onBlur={onBlur}
        id={id}
        placeholder={placeholder}
        value={value}
        autoComplete="off"
        required
        aria-invalid={!!errorId}
        aria-describedby={errorId}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false)
        }}
      />
      {open && filtered.length > 0 && (
        <div className="absolute z-10 inset-x-0 max-h-48 overflow-y-auto rounded-md border border-border bg-popover shadow-md">
          {filtered.map((item) => {
            function select() {
              onChange(item.name)
              onTypeChange?.(item.type)
              setOpen(false)
            }
            return (
              <button
                type="button"
                key={item.name}
                onMouseDown={(e) => {
                  e.preventDefault()
                  select()
                }}
                onBlur={onBlur}
                onClick={select}
                className="flex w-full justify-between gap-1 p-2 font-mono text-xs hover:bg-accent focus:bg-accent"
              >
                <span className="break-all">{item.name}</span>
                <span>({item.type})</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export interface DraftRow {
  id: number
  driver: string
  device: string
  tag: string
  value: string
}

export function destinationFor(row: DraftRow, options: WriteDestination[]) {
  return options.find(
    (dest) =>
      row.driver === dest.driver && row.tag === dest.tag && row.device === (dest.device ?? ''),
  )
}

export const selectClass =
  'block h-9 w-full min-w-0 rounded-md border border-input bg-card px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring'

export function WriteFields({
  row,
  options,
  change,
  submitted,
  index,
}: {
  row: DraftRow
  options: WriteDestination[]
  change: (row: DraftRow) => void
  submitted: boolean
  index?: number
}) {
  const { t } = useTranslation()
  const id = useId()
  const drivers = [...new Set(options.map((d) => d.driver))]
  const targets = options.filter((d) => d.driver === row.driver)
  const hasDevice = targets.some((d) => d.route === 'device-tag')
  const devices = [...new Set(targets.map((d) => d.device))]
  const tags = targets.filter((d) => (d.device ?? '') === row.device)
  const dest = destinationFor(row, options)
  const missing = !row.driver || !row.tag
  const missingError = t(index !== undefined ? 'write.batchRowMissing' : 'write.selectDriverAndTag')
  const error = !submitted
    ? null
    : !dest
      ? missing
        ? missingError
        : t('write.readOnly')
      : validateValue(row.value, dest.type, t)
  const invalid = !drivers.includes(row.driver)
    ? 'driver'
    : hasDevice && !devices.includes(row.device)
      ? 'device'
      : !dest
        ? 'tag'
        : 'value'
  function relation(field: string) {
    return {
      id: `${id}-${field}`,
      'aria-invalid': !!error && field === invalid,
      'aria-describedby': error && field === invalid ? id : undefined,
    }
  }
  const valueLabel = `${t('write.targetValue')}${dest ? ` (${dest.type})` : ''}`
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2 text-sm">
      <div className="space-y-1 min-w-0">
        <label htmlFor={`${id}-driver`}>{t('write.targetDriver')}</label>
        <select
          className={selectClass}
          {...relation('driver')}
          value={row.driver}
          required
          onChange={(e) =>
            change({ ...row, driver: e.target.value, tag: '', device: '', value: '' })
          }
        >
          <option value="">{t('write.selectDriver')}</option>
          {drivers.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      {hasDevice ? (
        <div className="space-y-1 min-w-0">
          <label htmlFor={`${id}-device`}>{t('write.device')}</label>
          <select
            className={selectClass}
            {...relation('device')}
            value={row.device}
            required
            onChange={(e) => change({ ...row, device: e.target.value, tag: '', value: '' })}
          >
            <option value="">—</option>
            {devices.map((device) => (
              <option key={device} value={device}>
                {device}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="self-end pb-2 text-xs text-muted-foreground">
          {row.driver && t('write.driverRoute')}
        </p>
      )}
      <div className="space-y-1 min-w-0">
        <label htmlFor={`${id}-tag`}>{t('write.tagName')}</label>
        <TagCombobox
          id={`${id}-tag`}
          errorId={relation('tag')['aria-describedby']}
          value={row.tag}
          placeholder={t('write.tagPlaceholder')}
          onChange={(tag) => change({ ...row, tag, value: '' })}
          availableTags={tags.map((d) => ({ name: d.tag, type: d.type }))}
        />
      </div>
      <div className="space-y-1 min-w-0">
        <label htmlFor={`${id}-value`}>{valueLabel}</label>
        {dest?.type === 'bool' ? (
          <select
            className={selectClass}
            {...relation('value')}
            required
            value={row.value}
            onChange={(e) => change({ ...row, value: e.target.value })}
          >
            <option value="">—</option>
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        ) : (
          <Input
            {...relation('value')}
            disabled={!dest}
            autoComplete="off"
            value={row.value}
            placeholder={dest?.type === 'bytes' ? 'Base64' : t('write.valuePlaceholder')}
            onChange={(e) => change({ ...row, value: e.target.value })}
          />
        )}
      </div>
      {error && (
        <p id={id} role="alert" className="text-sm text-status-error sm:col-span-2 break-all">
          {index === undefined ? error : t('write.batchRowError', { index, error })}
        </p>
      )}
    </div>
  )
}
