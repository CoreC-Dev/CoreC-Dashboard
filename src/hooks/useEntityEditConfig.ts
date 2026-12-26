import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConfigSnapshot } from '@/api/hooks'
import { useConfigPut } from '@/hooks/useConfigPut'
import { parseConfigYaml } from '@/lib/configYaml'
import { useConfigStore } from '@/stores/configStore'
import type { CoreCConfig } from '@/types/config'

/**
 * Shared edit-config state management for entity detail pages.
 *
 * Used by both the driver and transport edit sections — the
 * useState/useEffect/useMemo/handleReload logic is identical; only the
 * entity lookup and YAML builders differ between the two.
 *
 * The caller provides entity-specific logic via options; the hook manages
 * open/values/statusMsg state, pre-fill, preview/apply YAML, and reload.
 *
 * Fields tagged kind 'password' are never pre-filled with the
 * stored secret. A saved value is recorded in `secretSavedKeys` and the
 * form value stays '' — the card shows a "saved — leave blank to keep"
 * placeholder, and the blank field is simply omitted from the generated
 * YAML, so the apply merge keeps the server's stored value.
 */
interface UseEntityEditConfigOptions<TField extends { key: string; kind?: string }> {
  /** Draft ownership follows the selected entity. */
  entityName: string
  /** Editable fields for this entity type. */
  fields: readonly TField[]
  /** Extract field values from the parsed config for pre-fill.
   *  Return null to skip pre-fill (entity not found, no settings, etc.). */
  prefillValues: (cfg: CoreCConfig) => Record<string, string> | null
  /** Build the preview YAML (just this entity's section, readable for the operator). */
  buildPreviewYaml: (fields: readonly TField[], values: Record<string, string>) => string
  /** Build the apply YAML (merge edited entity into full config).
   *  Receives the raw YAML string and previewYaml as fallback. */
  buildApplyYaml: (
    rawYaml: string,
    fields: readonly TField[],
    values: Record<string, string>,
    previewYaml: string,
  ) => string
  /** i18n key for the success message. */
  successKey: string
}

/** State managed by useEntityEditConfig — passed to EntityEditConfigCard as a single prop. */
export interface EntityEditConfigState {
  open: boolean
  setOpen: React.Dispatch<React.SetStateAction<boolean>>
  values: Record<string, string>
  setField: (key: string, v: string) => void
  /** Password-kind fields that have a stored (server-side) value. */
  secretSavedKeys: ReadonlySet<string>
  previewYaml: string
  applyYaml: string
  statusMsg: { type: 'success' | 'error'; text: string } | null
  /** Stage a preview. Only the confirmation dialog can perform the reload. */
  handleReload: () => Promise<boolean>
  /** Verbatim error of the last failed reload — surfaced inside the confirmation dialog. */
  reloadError: string | null
  isReloading: boolean
}

export function useEntityEditConfig<TField extends { key: string; kind?: string }>(
  options: UseEntityEditConfigOptions<TField>,
) {
  const { fields, prefillValues, buildPreviewYaml, buildApplyYaml, successKey } = options

  const { t } = useTranslation()
  const { data: snapshot } = useConfigSnapshot()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<{
    entity: string
    baseline: { yaml: string; etag?: string }
    values?: Record<string, string>
  } | null>(null)
  const current = draft?.entity === options.entityName ? draft : null
  const baseline = current?.baseline ?? snapshot
  const rawYaml = baseline?.yaml
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null,
  )
  const [previewEntity, setPreviewEntity] = useState<string>()
  // The fields and the full-document merge must come from the same snapshot.
  const { filled, secretSavedKeys } = useMemo(() => {
    const saved = new Set<string>()
    let filled: Record<string, string> = {}
    try {
      if (rawYaml) filled = prefillValues(parseConfigYaml(rawYaml)) ?? {}
    } catch {
      // Invalid server YAML must never turn a partial preview into a full PUT.
      return { filled, secretSavedKeys: saved }
    }
    for (const f of fields) {
      if (f.kind === 'password' && filled[f.key]) {
        saved.add(f.key)
        filled[f.key] = ''
      }
    }
    return { filled, secretSavedKeys: saved }
  }, [rawYaml, prefillValues, fields])
  const values = current?.values ?? filled

  const previewYaml = useMemo(
    () => buildPreviewYaml(fields, values),
    [fields, values, buildPreviewYaml],
  )

  const applyYaml = useMemo(() => {
    if (!rawYaml) return ''
    try {
      return buildApplyYaml(rawYaml, fields, values, previewYaml)
    } catch {
      return ''
    }
  }, [rawYaml, fields, values, previewYaml, buildApplyYaml])

  const setField = (key: string, v: string) => {
    if (!baseline) return
    setDraft((prev) => ({
      entity: options.entityName,
      baseline,
      values: {
        ...(prev?.entity === options.entityName ? (prev.values ?? filled) : filled),
        [key]: v,
      },
    }))
  }

  const { dialogProps, setOpen: setPreviewOpen } = useConfigPut({
    source: 'entity',
    beforeYaml: rawYaml ?? null,
    afterYaml: applyYaml,
    etag: baseline?.etag,
    blocked: previewEntity !== options.entityName,
    onApplied: (yaml, etag, receipt) => {
      setDraft((prev) =>
        prev === draft ? { entity: options.entityName, baseline: { yaml, etag } } : prev,
      )
      const syncError = useConfigStore.getState().markSavedFromYaml(yaml, etag)
      const unsaved = receipt?.persistence === 'failed' || receipt?.persistence === 'no-path'
      setStatusMsg(
        unsaved
          ? { type: 'error', text: t('configReceipt.unsaved') }
          : syncError
            ? { type: 'error', text: t('configCenter.applySyncFailed', { error: syncError }) }
            : { type: 'success', text: t(successKey) },
      )
    },
  })
  const handleReload = async () => {
    setStatusMsg(null)
    setPreviewEntity(options.entityName)
    setPreviewOpen(true)
    return false
  }

  return {
    open,
    setOpen,
    values,
    setField,
    secretSavedKeys,
    previewYaml,
    applyYaml,
    statusMsg,
    handleReload,
    dialogProps,
    reloadError: dialogProps.applyError ?? null,
    isReloading: dialogProps.applying,
  }
}
