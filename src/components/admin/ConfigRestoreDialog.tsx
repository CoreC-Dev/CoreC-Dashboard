import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import { getConfigBackupPreview } from '@/api/endpoints'
import { useRestoreConfigBackup } from '@/api/hooks'
import { readConfigSnapshot } from '@/api/hooks/configDocument'
import { ConfigApplyConfirmationDialog } from '@/components/wizard/ConfigApplyConfirmationDialog'
import { type ConfigPreview, useConfigPreflight } from '@/hooks/useConfigPreflight'
import { useConfigStore } from '@/stores/configStore'
import type { ConfigBackupInfo } from '@/types/api'
import type { ServerConfigSnapshot } from '@/types/configDocument'

export interface RestoreTarget extends ConfigPreview {
  backup: ConfigBackupInfo
}

interface RestoreProps {
  target: RestoreTarget
  close: (message?: { type: 'success' | 'error'; text: string }) => void
}

/** Freeze both sides on open. Background refetches never advance the approved version. */
export function ConfigRestoreDialog({ target, close }: RestoreProps) {
  const { t } = useTranslation()
  const restore = useRestoreConfigBackup()
  const { backup, generation } = target
  const [review, setReview] = useState<{
    target: RestoreTarget
    base: ServerConfigSnapshot
    yaml: string
    backupSHA256?: string
  }>()
  const [loadError, setLoadError] = useState<string>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (generation !== getConnectionGeneration()) return
    let cancelled = false
    void Promise.all([readConfigSnapshot(), getConfigBackupPreview(backup.name)]).then(
      ([base, preview]) => {
        if (cancelled || generation !== getConnectionGeneration()) return
        setReview({ target, base, ...preview })
      },
      (error: unknown) => {
        if (!cancelled && generation === getConnectionGeneration()) {
          setLoadError(error instanceof Error ? error.message : String(error))
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [backup.name, generation, target])

  const snapshot = review?.target === target ? review : undefined
  const etag = snapshot?.base.etag
  const backupSHA256 = snapshot?.backupSHA256
  const capabilities = snapshot?.base.metadata?.capabilities
  const protectedRestore =
    etag &&
    backupSHA256 &&
    capabilities?.includes('conditional-restore') &&
    capabilities.includes('backup-sha256')
  let blocked = error
  if (loadError !== undefined) blocked = t('config.backupsDiffFailed', { error: loadError })
  else if (snapshot && (!snapshot.base.yaml.trim() || !snapshot.yaml.trim())) {
    blocked = t('configCenter.applyBlockedSeed')
  } else if (snapshot && !protectedRestore) blocked = t('config.restoreUnsupported')
  const { claim, props, conflict } = useConfigPreflight(
    {
      preview: target,
      beforeYaml: snapshot?.base.yaml ?? null,
      afterYaml: snapshot?.yaml ?? '',
      etag,
      blocked,
    },
    restore,
  )

  const onConfirm = async () => {
    if (!snapshot || !protectedRestore || !etag || !claim()) return
    try {
      const result = await restore.mutateAsync({
        name: backup.name,
        ifMatch: etag,
        backupSHA256,
        generation,
      })
      if (generation !== getConnectionGeneration()) return
      if (result.outcome === 'rejected') {
        setError(t('config.backupsRestoreRejected', { status: result.status, error: result.error }))
        return
      }
      const version = result.receipt?.etag
      if (
        result.backupSHA256 !== backupSHA256 ||
        !version ||
        version === etag ||
        result.receipt?.apply !== 'applied' ||
        useConfigStore.getState().markSavedFromYaml(snapshot.yaml, version)
      ) {
        close({ type: 'error', text: t('config.restoreUnverified') })
        return
      }
      if (result.receipt?.persistence === 'failed' || result.receipt?.persistence === 'no-path') {
        close({ type: 'error', text: t('configReceipt.unsaved') })
      } else close({ type: 'success', text: t('config.backupsRestoreSuccess') })
    } catch {
      // A failed request keeps the preview open. A 412 refresh is comparison-only.
    }
  }
  return (
    <ConfigApplyConfirmationDialog
      {...props}
      source="backup"
      applyError={
        conflict.active
          ? t(conflict.yaml ? 'config.restoreConflictDiff' : 'config.restoreConflict')
          : props.applyError
      }
      backup={`${backup.name} · ${new Date(backup.timestamp).toLocaleString()}`}
      onOpenChange={(open) => {
        if (!open && !restore.isPending) close()
      }}
      onConfirm={onConfirm}
    />
  )
}
