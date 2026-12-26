/**
 * Registry → Edit-Field Adapter
 *
 * Converts settingsRegistry's `SettingsField` metadata to the flat
 * `{ key, labelKey, kind, options?, placeholder? }` shape consumed by
 * EntityEditConfigCard in detail pages.
 *
 * **Single source of truth:** detail pages derive their edit fields
 *  from the registry via this adapter — never from local `*_FIELDS`
 *  arrays. The adapter carries `group` (settings vs top-level) and
 *  `boolean` so detail pages can build YAML correctly and convert
 *  boolean selects on save.
 */

import { patchConfigSource } from '@/lib/configDraftYaml'
import { jsonDeepEqual } from '@/lib/configHelpers'
import { dumpConfigYaml } from '@/lib/configYaml'
import { decodeHeaderRows, headerMap, headerRows } from '@/lib/httpHeaders'
import {
  DRIVER_SETTINGS_REGISTRY,
  type SettingsField,
  TRANSPORT_SETTINGS_REGISTRY,
  type TypeFieldRegistry,
} from '@/lib/settingsRegistry'
import type { CoreCConfig, DriverConfig, TransportConfig } from '@/types/config'

/** Flat edit-field shape（lib 层定义，不引用 components）。 */
export interface RegistryEditField {
  key: string
  labelKey: string
  kind: 'text' | 'number' | 'select' | 'password'
  options?: readonly string[]
  default?: unknown
  placeholder?: string
  /** Whether this field lives inside `settings` or as a top-level sibling.
   *  Carried so detail pages can place values correctly when building YAML
   *  (e.g. driver `tags-file` is top-level, not inside `settings`). */
  group: 'settings' | 'top'
  /** Whether this select field stores a YAML boolean (options are "true"/"false").
   *  Set when the registry field type is `boolean`; lets detail pages convert
   *  the string form used by the edit control back to a real boolean on save. */
  boolean?: boolean
}

/** Map registry FieldType → edit-field kind (7→4). `boolean` is rendered as a
 *  true/false select (EntityEditConfigCard has no checkbox); the caller can
 *  detect this via the `boolean` flag and convert on save. `password` keeps
 *  its own kind so the detail-page form renders a masked input with a
 *  show/hide toggle and never echoes the stored secret. */
function mapFieldType(type: SettingsField['type']): RegistryEditField['kind'] {
  switch (type) {
    case 'text':
    case 'duration':
      return 'text'
    case 'password':
      return 'password'
    case 'number':
      return 'number'
    case 'enum':
    case 'select':
      return 'select'
    case 'boolean':
      return 'select'
    case 'object':
      return 'text'
  }
}

type Entity = DriverConfig | TransportConfig

function storedValue(entity: Entity, field: RegistryEditField): unknown {
  return field.group === 'settings'
    ? entity.settings?.[field.key]
    : entity[field.key as keyof Entity]
}

function fieldText(field: RegistryEditField, value: unknown): string {
  if (value === undefined || value === null) return ''
  if (field.key === 'headers') return JSON.stringify(headerRows(value))
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

export function registryEditValues(entity: Entity, fields: readonly RegistryEditField[]) {
  const values: Record<string, string> = {}
  const secretSavedKeys = new Set<string>()
  for (const field of fields) {
    const text = fieldText(field, storedValue(entity, field))
    if (field.kind === 'password' && text) secretSavedKeys.add(field.key)
    values[field.key] = field.kind === 'password' ? '' : text
  }
  return { values, secretSavedKeys }
}

export function registryFieldValue(
  field: RegistryEditField,
  raw: string,
  current: unknown,
): unknown {
  if (field.key === 'headers') {
    const headers = headerMap(decodeHeaderRows(raw))
    if (!headers) return null
    if (!Object.keys(headers).length && current === undefined) return undefined
    return raw === fieldText(field, current) ? current : headers
  }
  if (!raw.trim()) return undefined
  if (raw === fieldText(field, current)) return current
  if (field.boolean) return raw.trim() === 'true'
  if (field.kind === 'number' || typeof field.default === 'number') {
    const value = Number(raw)
    return Number.isFinite(value) ? value : raw
  }
  return raw
}

/** Only editable, changed values enter the patch. The card never receives a password. */
export function registryEdit(
  entity: Entity,
  fields: readonly RegistryEditField[],
  values: Record<string, string>,
) {
  const preview: Record<string, unknown> = { name: entity.name, type: entity.type }
  const settings: Record<string, unknown> = {}
  const changes: Record<string, unknown> = {}
  let valid = true
  for (const field of fields) {
    const { key, group } = field
    const current = storedValue(entity, field)
    const value = registryFieldValue(field, values[key] ?? '', current)
    if (value === undefined) continue
    if (value === null) {
      valid = false
      continue
    }
    const visible = group === 'settings' ? settings : preview
    visible[key] = field.kind === 'password' ? '••••••' : maskSecrets(value)
    if (jsonDeepEqual(current, value)) continue
    if (group === 'settings') {
      const updated = (changes.settings ??= { ...entity.settings }) as Record<string, unknown>
      updated[key] = value
    } else changes[key] = value
  }
  if (Object.keys(settings).length) preview.settings = settings
  return { preview, changes, valid }
}

const secretKeys = new Set(
  [...Object.values(DRIVER_SETTINGS_REGISTRY), ...Object.values(TRANSPORT_SETTINGS_REGISTRY)]
    .flatMap((registry) => registry.groups.flatMap((group) => group.fields))
    .filter((field) => field.type === 'password')
    .map((field) => field.key),
)

function maskSecrets(value: unknown, previous?: unknown, changed?: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item, i) =>
      maskSecrets(item, Array.isArray(previous) ? previous[i] : undefined, changed),
    )
  }
  if (!value || typeof value !== 'object') return value
  const prior = previous as Record<string, unknown> | undefined
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const old = prior?.[key]
      if (
        secretKeys.has(key) ||
        /(?:^|[-_])(secret|password|passwd|token|authorization|cookie|api[-_]?key)$/i.test(key)
      ) {
        return [key, changed && !jsonDeepEqual(item, old) ? changed : '••••••']
      }
      return [key, maskSecrets(item, old, changed)]
    }),
  )
}

/** Display only. Never substitute redacted or regenerated text for the reviewed payload. */
export function maskedEntityPreview(
  yaml: string,
  config: CoreCConfig,
  before?: CoreCConfig,
  changed?: string,
): string {
  const masked = maskSecrets(config, before, changed) as CoreCConfig
  if (jsonDeepEqual(config, masked)) return yaml
  return patchConfigSource(yaml, masked) ?? dumpConfigYaml(masked)
}

/** Convert a single SettingsField to a RegistryEditField. */
function toEditField(field: SettingsField, group: 'settings' | 'top'): RegistryEditField {
  const isBoolean = field.type === 'boolean'
  return {
    key: field.key,
    labelKey: field.label,
    kind: mapFieldType(field.type),
    options: isBoolean ? ['true', 'false'] : field.options,
    default: field.default,
    placeholder:
      field.placeholder ?? (field.default !== undefined ? String(field.default) : undefined),
    group,
    boolean: isBoolean || undefined,
  }
}

/**
 * Flatten a TypeFieldRegistry (+ optional top-level fields) into a flat
 * array of RegistryEditFields for detail-page edit forms.
 *
 * @param registry  The driver/transport field registry (groups of fields).
 * @param toplevel  Top-level fields (siblings of `settings`, e.g. tags-file).
 * @returns Flat array of edit fields in registry order. Fields from `registry`
 *  are tagged `group: 'settings'`; fields from `toplevel` are tagged
 *  `group: 'top'` so detail pages can place them correctly when building YAML.
 */
export function registryToEditFields(
  registry: TypeFieldRegistry | undefined,
  toplevel: readonly SettingsField[] = [],
): RegistryEditField[] {
  const fields: RegistryEditField[] = []
  if (registry) {
    for (const group of registry.groups) {
      for (const field of group.fields) {
        // Skip composite 'object' fields — detail-page quick-edit uses flat
        // fields only. The wizard renders them via RegistryFieldGrid; the
        // YAML editor (Monaco) is always available as a catch-all.
        if (field.type === 'object') continue
        fields.push(toEditField(field, 'settings'))
      }
    }
  }
  for (const field of toplevel) {
    fields.push(toEditField(field, 'top'))
  }
  return fields
}
