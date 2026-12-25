import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConfigSnapshot, useUpdateConfig } from '@/api/hooks'
import { isConfigConflict, useConfigConflict } from '@/hooks/useConfigConflict'
import { parseConfigYaml } from '@/lib/configYaml'
import { useConfigHistoryStore } from '@/stores/configHistoryStore'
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
  /** i18n key for the failure message fallback. */
  failureKey: string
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
  /**
   * Hot-reload the apply YAML via PUT /configs. Resolves to whether the
   * reload succeeded so the caller's confirmation dialog (detail
   * pages wrap this behind ConfigApplyConfirmationDialog) can stay open
   * on failure.
   */
  handleReload: () => Promise<boolean>
  /** Verbatim error of the last failed reload — surfaced inside the confirmation dialog. */
  reloadError: string | null
  isReloading: boolean
}

export function useEntityEditConfig<TField extends { key: string; kind?: string }>(
  options: UseEntityEditConfigOptions<TField>,
) {
  const { fields, prefillValues, buildPreviewYaml, buildApplyYaml, successKey, failureKey } =
    options

  const { t } = useTranslation()
  const updateConfig = useUpdateConfig()
  const addSnapshot = useConfigHistoryStore((s) => s.addSnapshot)
  const { data: snapshot } = useConfigSnapshot()
  const conflict = useConfigConflict(updateConfig)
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
  // Last failed reload's message, kept separately so the confirmation dialog
  // can render it in place (applyError slot) while statusMsg feeds the card.
  const [reloadError, setReloadError] = useState<string | null>(null)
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

  const handleReload = async () => {
    if (conflict.active || updateConfig.isPending) return false
    if (!baseline || !applyYaml) {
      setReloadError(t('configCenter.applyBlockedSeed'))
      return false
    }
    setStatusMsg(null)
    setReloadError(null)
    try {
      const etag = await updateConfig.mutateAsync({ payload: applyYaml, ifMatch: baseline.etag })
      setDraft((prev) =>
        prev === draft ? { entity: options.entityName, baseline: { yaml: applyYaml, etag } } : prev,
      )
      addSnapshot(applyYaml)
      setStatusMsg({ type: 'success', text: t(successKey) })
      return true
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : ''
      const text = isConfigConflict(err) ? t('configCenter.conflict') : msg || t(failureKey)
      setReloadError(text)
      setStatusMsg({ type: 'error', text })
      return false
    }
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
    reloadError: conflict.active ? conflict.message : reloadError,
    conflict: conflict.active,
    beforeYaml: conflict.yaml ?? rawYaml ?? null,
    isReloading: updateConfig.isPending,
  }
}
