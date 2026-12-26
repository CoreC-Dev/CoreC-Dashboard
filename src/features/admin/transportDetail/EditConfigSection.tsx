import { dump } from 'js-yaml'
import type React from 'react'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { EntityEditConfigCard } from '@/components/admin/DetailPageParts'
import { ConfigApplyConfirmationDialog } from '@/components/wizard/ConfigApplyConfirmationDialog'
import { useEntityEditConfig } from '@/hooks/useEntityEditConfig'
import { dumpConfigYaml, parseConfigYaml, upsertTransport } from '@/lib/configYaml'
import { decodeHeaderRows, headerMap, headerRows } from '@/lib/httpHeaders'
import { type RegistryEditField, registryToEditFields } from '@/lib/registryAdapter'
import { getTransportFieldRegistry, TRANSPORT_TOPLEVEL_FIELDS } from '@/lib/settingsRegistry'
import type { CoreCConfig, TransportConfig } from '@/types/config'
import type { TransportStatus } from '@/types/models'

// Renders a collapsible form that lets operators edit a transport's northbound
// publishing parameters, preview the generated YAML and hot-reload it through
// PUT /configs (useUpdateConfig). Field METADATA is derived from the settings
// registry (single source of truth) via the
// registryToEditFields adapter. The set of fields shown is a curated
// presentation choice (quick-edit form): advanced/dynamic fields (TLS certs,
// command-forward-topic/secret, fallback dynamic-select, connect-retry tuning)
// are edited via the wizard, not this form.

// Curated field keys exposed by the quick-edit form. The registry is the single
// source of metadata (label/placeholder/options/type/group/boolean); this list
// only selects which fields appear here.
const MQTT_EDIT_KEYS = new Set([
  'broker',
  'topic-template',
  'client-id',
  'qos',
  'data-topic',
  'command-topic',
  'retained',
  'clean-session',
  'keep-alive',
  'connect-timeout',
  'publish-timeout',
  'auto-reconnect',
  'username',
  'password',
  'retry-count',
  'buffer-size',
])
const HTTP_EDIT_KEYS = new Set([
  'url',
  'method',
  'headers',
  'webhook-addr',
  'webhook-path',
  'webhook-secret',
  'timeout',
  'max-idle-conns',
  'idle-conn-timeout',
  'batch-size',
  'flush-interval',
  'retry-count',
  'buffer-size',
])
const NOTIFY_EDIT_KEYS = new Set([
  'channel',
  'cooldown',
  'webhook-url',
  'template',
  'smtp-host',
  'smtp-port',
  'smtp-user',
  'smtp-pass',
  'from',
  'to',
  'subject',
  'body',
  'url',
  'method',
  'headers',
  'body-template',
  'batch-size',
  'flush-interval',
  'retry-count',
  'buffer-size',
])

/** Resolve the curated edit fields for a transport type from the settings
 *  registry, preserving registry order. */
export function getTransportFields(type: string): readonly RegistryEditField[] {
  const lower = type.toLowerCase()
  const isMqtt = lower.includes('mqtt')
  const isHttp = lower.includes('http')
  const isNotify = lower.includes('notify')
  if (!isMqtt && !isHttp && !isNotify) return []
  const keys = isMqtt ? MQTT_EDIT_KEYS : isHttp ? HTTP_EDIT_KEYS : NOTIFY_EDIT_KEYS
  const all = registryToEditFields(getTransportFieldRegistry(type), TRANSPORT_TOPLEVEL_FIELDS)
  return all.filter((f) => keys.has(f.key))
}

function configValueToString(f: RegistryEditField, src: unknown): string {
  if (src === undefined || src === null) return ''
  if (f.key === 'headers') return JSON.stringify(headerRows(src))
  if (typeof src === 'object') return JSON.stringify(src)
  return String(src)
}

function buildTransportEntry(
  transport: TransportStatus,
  fields: readonly RegistryEditField[],
  values: Record<string, string>,
): Record<string, unknown> {
  const settings: Record<string, unknown> = {}
  const top: Record<string, unknown> = {}
  for (const f of fields) {
    const raw = (values[f.key] ?? '').trim()
    if (raw === '') continue
    let val: unknown
    if (f.key === 'headers') {
      const headers = headerMap(decodeHeaderRows(raw))
      if (!headers) continue
      val = headers
    } else if (f.boolean) {
      val = raw === 'true'
    } else if (f.kind === 'number') {
      const n = Number(raw)
      val = Number.isNaN(n) ? raw : n
    } else {
      val = raw
    }
    if (f.group === 'settings') settings[f.key] = val
    else top[f.key] = val
  }
  const entry: Record<string, unknown> = { name: transport.name, type: transport.type }
  if (Object.keys(settings).length > 0) entry.settings = settings
  // Top-level transport fields (batch-size, flush-interval, retry-count, buffer-size).
  for (const [k, v] of Object.entries(top)) entry[k] = v
  return entry
}

function buildTransportYaml(
  transport: TransportStatus,
  fields: readonly RegistryEditField[],
  values: Record<string, string>,
): string {
  return dump(
    { transports: [buildTransportEntry(transport, fields, values)] },
    { skipInvalid: true, noRefs: true, lineWidth: -1 },
  )
}

export const TransportEditConfigSection: React.FC<{ transport: TransportStatus }> = ({
  transport,
}) => {
  const { t } = useTranslation()
  const fields = useMemo(() => getTransportFields(transport.type), [transport.type])

  const prefillValues = useCallback(
    (cfg: CoreCConfig): Record<string, string> | null => {
      const me = cfg.transports?.find((tp) => tp.name === transport.name)
      if (!me) return null
      const init: Record<string, string> = {}
      for (const f of fields) {
        const src = f.group === 'settings' ? me.settings?.[f.key] : me[f.key as keyof typeof me]
        init[f.key] = configValueToString(f, src)
      }
      return init
    },
    [transport.name, fields],
  )

  const buildPreviewYaml = useCallback(
    (flds: readonly RegistryEditField[], vals: Record<string, string>) =>
      buildTransportYaml(transport, flds, vals),
    [transport],
  )

  const buildApplyYaml = useCallback(
    (raw: string, flds: readonly RegistryEditField[], vals: Record<string, string>): string => {
      if (!headerMap(decodeHeaderRows(vals.headers))) return ''
      const fullConfig = parseConfigYaml(raw)
      const existing = fullConfig.transports?.find((tp) => tp.name === transport.name)
      const entry = buildTransportEntry(transport, flds, vals)
      const base: TransportConfig = existing ?? {
        name: transport.name,
        type: transport.type,
        settings: {},
      }
      // Deep-merge settings onto the saved transport: fields the quick-edit
      // form leaves blank (masked secrets above all) are omitted
      // from `entry` and must keep the stored value — a shallow
      // `{...base, ...entry}` would wipe them.
      const updatedTransport = {
        ...base,
        ...entry,
        settings: {
          ...(base.settings ?? {}),
          ...((entry.settings as Record<string, unknown>) ?? {}),
        },
      } as TransportConfig
      return dumpConfigYaml(upsertTransport(fullConfig, updatedTransport))
    },
    [transport],
  )

  const edit = useEntityEditConfig<RegistryEditField>({
    entityName: transport.name,
    fields,
    prefillValues,
    buildPreviewYaml,
    buildApplyYaml,
    successKey: 'transports.editConfig.reloadSuccess',
  })

  return (
    <>
      <EntityEditConfigCard
        edit={edit}
        fields={fields}
        fieldIdPrefix="transport-field-"
        labelFor={(f) => t(f.labelKey)}
        labels={{
          title: t('transports.editConfig.title'),
          description: t('transports.editConfig.description'),
          toggleAriaLabel: t('transports.editConfig.toggle'),
          unsupportedMessage: t('transports.editConfig.unsupportedProtocol'),
          yamlPreviewLabel: t('transports.editConfig.yamlPreview'),
          reloadingLabel: t('transports.editConfig.reloading'),
          reloadButtonLabel: t('transports.editConfig.previewAndReload'),
          savedSecretPlaceholder: t('transports.editConfig.savedSecret'),
          showSecretAriaLabel: t('transports.editConfig.showSecret'),
          hideSecretAriaLabel: t('transports.editConfig.hideSecret'),
        }}
      />
      <ConfigApplyConfirmationDialog {...edit.dialogProps} />
    </>
  )
}
