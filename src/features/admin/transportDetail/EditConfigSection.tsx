import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { EntityEditConfigCard } from '@/components/admin/DetailPageParts'
import { ConfigApplyConfirmationDialog } from '@/components/wizard/ConfigApplyConfirmationDialog'
import { useEntityEditConfig } from '@/hooks/useEntityEditConfig'
import { type RegistryEditField, registryToEditFields } from '@/lib/registryAdapter'
import { getTransportFieldRegistry, TRANSPORT_TOPLEVEL_FIELDS } from '@/lib/settingsRegistry'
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

export const TransportEditConfigSection: React.FC<{ transport: TransportStatus }> = ({
  transport,
}) => {
  const { t } = useTranslation()
  const fields = useMemo(() => getTransportFields(transport.type), [transport.type])

  const edit = useEntityEditConfig({
    section: 'transports',
    entityName: transport.name,
    entityType: transport.type,
    fields,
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
