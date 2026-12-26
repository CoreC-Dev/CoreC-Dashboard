import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import { useUpdateConfig } from '@/api/hooks'
import {
  type ConfigPreview,
  captureConfigPreview,
  useConfigPreflight,
} from '@/hooks/useConfigPreflight'
import { configEqual } from '@/lib/configHelpers'
import { parseConfigYaml } from '@/lib/configYaml'
import { useConfigHistoryStore } from '@/stores/configHistoryStore'
import type { ConfigReceipt } from '@/types/configDocument'

interface ConfigPutOptions {
  source: 'form' | 'yaml' | 'entity'
  beforeYaml: string | null
  afterYaml: string
  etag?: string
  blocked?: boolean | string
  validationErrors?: string[]
  validationWarnings?: string[]
  isCurrent?: () => boolean
  onApplied: (yaml: string, etag: string | undefined, receipt?: ConfigReceipt) => void
}

export function compareConfigPreview(beforeYaml: string | null, afterYaml: string) {
  try {
    const before = beforeYaml === null ? {} : parseConfigYaml(beforeYaml)
    const after = beforeYaml === afterYaml ? before : parseConfigYaml(afterYaml)
    return { before, after, changed: !configEqual(before, after) }
  } catch {
    return null
  }
}

/** Shared, single-use preview for each editor that writes a full configuration. */
export function useConfigPut(options: ConfigPutOptions) {
  const { t } = useTranslation()
  const updateMutation = useUpdateConfig()
  const [preview, setPreview] = useState<ConfigPreview | null>(null)
  const { etag, beforeYaml, afterYaml, source, validationErrors, validationWarnings } = options
  const comparison = useMemo(
    () => (preview ? compareConfigPreview(beforeYaml, afterYaml) : undefined),
    [preview, beforeYaml, afterYaml],
  )
  const blockedReason =
    typeof options.blocked === 'string'
      ? options.blocked
      : options.blocked
        ? t('configCenter.applyBlockedSeed')
        : undefined
  const { claim, props, conflict } = useConfigPreflight(
    {
      preview,
      beforeYaml,
      afterYaml,
      etag,
      blocked:
        blockedReason ??
        (!afterYaml.trim() || beforeYaml === null
          ? t('configCenter.applyBlockedSeed')
          : comparison === null
            ? t('applyDialog.comparisonUnavailable')
            : comparison?.changed === false
              ? t('configCenter.noEffectiveChanges')
              : validationErrors?.[0]),
    },
    updateMutation,
  )

  const setOpen = (open: boolean) => {
    if (updateMutation.isPending) return
    updateMutation.reset()
    setPreview(open ? captureConfigPreview() : null)
  }

  const onConfirm = async () => {
    if (!preview || !comparison?.changed || (options.isCurrent && !options.isCurrent()) || !claim())
      return false
    const { generation } = preview
    let receipt: ConfigReceipt | undefined
    try {
      receipt = await updateMutation.mutateAsync({
        generation,
        payload: afterYaml,
        ifMatch: etag,
        ...(props.preflight.envMaterialization ? { allow_env_materialization: true } : {}),
      })
    } catch {
      // Mutation state keeps the dialog open with the rejection or conflict diff.
      return false
    }
    if (generation !== getConnectionGeneration()) return false
    setPreview(null)
    useConfigHistoryStore.getState().addSnapshot(afterYaml, 'PUT /configs', receipt?.etag)
    // Missing response metadata must never downgrade a versioned draft to a blind write.
    options.onApplied(afterYaml, receipt?.etag ?? etag, receipt)
    return true
  }

  return {
    updateMutation,
    conflict,
    setOpen,
    dialogProps: {
      ...props,
      // A conflict replaces only the displayed baseline, never the authorized one.
      comparison: props.conflict ? undefined : comparison,
      source,
      onConfirm,
      onOpenChange: setOpen,
      validationErrors,
      validationWarnings: [...(validationWarnings ?? []), ...props.validationWarnings],
    },
  }
}
