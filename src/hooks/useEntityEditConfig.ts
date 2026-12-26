import { dump } from 'js-yaml'
import type React from 'react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useConfigSnapshot } from '@/api/hooks'
import { useConfigPut } from '@/hooks/useConfigPut'
import { patchConfigSource } from '@/lib/configDraftYaml'
import { parseConfigYaml } from '@/lib/configYaml'
import { type RegistryEditField, registryEdit, registryEditValues } from '@/lib/registryAdapter'
import { useConfigStore } from '@/stores/configStore'

interface UseEntityEditConfigOptions {
  section: 'drivers' | 'transports'
  entityName: string
  entityType: string
  fields: readonly RegistryEditField[]
  successKey: string
}

interface EntityDraft {
  entity: string
  baseline: { yaml: string; etag?: string }
  values?: Record<string, string>
  /** Undefined before review, null if the edit cannot be patched losslessly. */
  reviewedYaml?: string | null
}

export interface EntityEditConfigState {
  open: boolean
  setOpen: React.Dispatch<React.SetStateAction<boolean>>
  values: Record<string, string>
  setField: (key: string, v: string) => void
  secretSavedKeys: ReadonlySet<string>
  previewYaml: string
  canApply: boolean
  applyNotice: string | null
  statusMsg: { type: 'success' | 'error'; text: string } | null
  handleReload: () => void
  isReloading: boolean
}

export function useEntityEditConfig({
  section,
  entityName,
  entityType,
  fields,
  successKey,
}: UseEntityEditConfigOptions) {
  const { t } = useTranslation()
  const { data: snapshot } = useConfigSnapshot()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<EntityDraft | null>(null)
  const current = draft?.entity === entityName ? draft : null
  const baseline = current?.baseline ?? snapshot
  const rawYaml = baseline?.yaml
  const [statusMsg, setStatusMsg] = useState<EntityEditConfigState['statusMsg']>(null)

  // Pin the form, full document and version together on the first edit.
  const base = useMemo(() => {
    if (!rawYaml) return null
    try {
      const config = parseConfigYaml(rawYaml)
      const rows = config[section]
      if (!Array.isArray(rows)) return null
      const matches = rows.filter((item) => item?.name === entityName)
      const entity = matches[0]
      if (!entity || matches.length !== 1 || entity.type !== entityType) return null
      if (
        entity.settings != null &&
        (typeof entity.settings !== 'object' || Array.isArray(entity.settings))
      )
        return null
      return { config, rows, entity, ...registryEditValues(entity, fields) }
    } catch {
      return null
    }
  }, [rawYaml, section, entityName, entityType, fields])
  const values = current?.values ?? base?.values ?? {}
  const edit = useMemo(() => {
    if (!base) return null
    const { preview, changes, valid } = registryEdit(base.entity, fields, values)
    return {
      changes,
      valid,
      previewYaml: dump({ [section]: [preview] }, { noRefs: true, lineWidth: -1 }),
    }
  }, [base, fields, section, values])
  const changed =
    !!edit && Object.keys(edit.changes).length > 0 && current?.reviewedYaml !== rawYaml
  const unsafe = !edit?.valid || current?.reviewedYaml === null
  const canApply = !!current && changed && !unsafe
  const applyNotice = !baseline
    ? null
    : unsafe
      ? t('configCenter.entityPreviewUnavailable')
      : !changed
        ? t('configCenter.noEffectiveChanges')
        : null

  const setField = (key: string, v: string) => {
    if (!baseline || !base) return
    setDraft((prev) => ({
      entity: entityName,
      baseline,
      values: {
        ...(prev?.entity === entityName ? (prev.values ?? base.values) : base.values),
        [key]: v,
      },
    }))
  }

  const { dialogProps, setOpen: setPreviewOpen } = useConfigPut({
    source: 'entity',
    beforeYaml: rawYaml ?? null,
    afterYaml: current?.reviewedYaml ?? '',
    etag: baseline?.etag,
    blocked: !canApply || !current?.reviewedYaml,
    onApplied: (yaml, etag, receipt) => {
      setDraft((prev) => (prev === draft ? { entity: entityName, baseline: { yaml, etag } } : prev))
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

  // The full source walk and round-trip check run only on explicit preview.
  const handleReload = () => {
    if (!canApply || !current || !base || !edit || dialogProps.applying) return
    const rows = base.rows.map((row) => (row === base.entity ? { ...row, ...edit.changes } : row))
    const reviewedYaml = patchConfigSource(current.baseline.yaml, {
      ...base.config,
      [section]: rows,
    })
    setStatusMsg(null)
    setDraft({ ...current, reviewedYaml })
    if (reviewedYaml && reviewedYaml !== current.baseline.yaml) setPreviewOpen(true)
  }

  return {
    open,
    setOpen,
    values,
    setField,
    secretSavedKeys: base?.secretSavedKeys ?? new Set<string>(),
    previewYaml: edit?.previewYaml ?? '',
    canApply,
    applyNotice,
    statusMsg,
    handleReload,
    dialogProps,
    isReloading: dialogProps.applying,
  }
}
