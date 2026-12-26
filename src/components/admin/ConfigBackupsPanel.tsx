import { AlertCircle, Archive, Camera, GitCompare, RefreshCw, RotateCcw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  useConfigBackupContent,
  useConfigBackups,
  useConfigRaw,
  useCreateConfigBackup,
} from '@/api/hooks'
import { ConfigRestoreDialog, type RestoreTarget } from '@/components/admin/ConfigRestoreDialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InlinePanelSkeleton } from '@/components/ui/page-skeleton'
import { ScrollArea } from '@/components/ui/scroll-area'
import { captureConfigPreview } from '@/hooks/useConfigPreflight'
import { computeLcsDiff } from '@/lib/yamlDiff'
import type { ConfigBackupInfo } from '@/types/api'

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type BackupMessage = { type: 'success' | 'error'; text: string }

/** Server backups are snapshots of the file, not of unsaved runtime changes. */
export function ConfigBackupsPanel() {
  const { t } = useTranslation()
  const backupsQuery = useConfigBackups()
  const snapshot = useCreateConfigBackup()
  const [diffTarget, setDiffTarget] = useState<ConfigBackupInfo | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null)
  const [notice, setNotice] = useState<BackupMessage | null>(null)
  const backups = backupsQuery.data?.backups ?? []

  const takeSnapshot = async () => {
    setNotice(null)
    try {
      const result = await snapshot.mutateAsync()
      setNotice(
        result.outcome === 'created'
          ? { type: 'success', text: t('config.backupsSnapshotCreated', { name: result.name }) }
          : {
              type: 'error',
              text: `${t('config.backupsSnapshotFailed')} (${result.status}): ${result.error}`,
            },
      )
    } catch (error) {
      setNotice({
        type: 'error',
        text: `${t('config.backupsSnapshotFailed')}: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
  }

  return (
    <Card className="border-border bg-card">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 p-4">
        <div>
          <CardTitle className="flex items-center gap-2 text-sm font-semibold">
            <Archive className="size-4 text-primary" />
            {t('config.backupsTitle')}
          </CardTitle>
          <CardDescription className="text-xs">{t('config.backupsDesc')}</CardDescription>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button
            variant="outline"
            size="sm"
            onClick={takeSnapshot}
            disabled={snapshot.isPending}
            className="h-8 text-xs"
            data-testid="backup-snapshot-now"
          >
            <Camera className="size-3.5" />
            {t('config.backupsSnapshotNow')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => backupsQuery.refetch()}
            disabled={backupsQuery.isFetching}
            className="h-8 text-xs"
          >
            <RefreshCw className={`size-3.5 ${backupsQuery.isFetching ? 'animate-spin' : ''}`} />
            {t('common.refresh')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-4 pt-0">
        {notice && (
          <p
            role={notice.type === 'error' ? 'alert' : 'status'}
            className={`mb-3 break-all rounded-lg border p-2 text-xs ${notice.type === 'error' ? 'text-status-error' : 'text-status-running'}`}
          >
            {notice.text}
          </p>
        )}
        {backupsQuery.isLoading ? (
          <InlinePanelSkeleton rows={4} />
        ) : backupsQuery.isError ? (
          <div className="space-y-3 py-6 text-center">
            <AlertCircle className="mx-auto size-7 text-status-error" />
            <p className="break-all text-xs text-status-error">
              {backupsQuery.error.message || t('common.error')}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => backupsQuery.refetch()}
              disabled={backupsQuery.isFetching}
            >
              {t('common.retry')}
            </Button>
          </div>
        ) : backups.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            {t('config.backupsEmpty')}
          </p>
        ) : (
          <ScrollArea className="h-56">
            <div className="space-y-2 pr-3">
              {backups.map((backup) => (
                <div
                  key={backup.name}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 p-2.5"
                >
                  <div className="min-w-0 break-all font-mono text-xs">
                    <div>{new Date(backup.timestamp).toLocaleString()}</div>
                    <div className="text-muted-foreground">
                      {backup.name} · {formatSize(backup.size)}
                    </div>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setDiffTarget(backup)}
                      className="h-7 text-xs"
                    >
                      <GitCompare className="size-3" />
                      {t('config.backupsDiff')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setNotice(null)
                        setRestoreTarget({ ...captureConfigPreview(), backup })
                      }}
                      disabled={!!restoreTarget}
                      className="h-7 text-xs"
                    >
                      <RotateCcw className="size-3" />
                      {t('config.backupsRestore')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </ScrollArea>
        )}
      </CardContent>
      {diffTarget && <BackupDiff backup={diffTarget} close={() => setDiffTarget(null)} />}
      {restoreTarget && (
        <ConfigRestoreDialog
          target={restoreTarget}
          close={(message) => {
            setRestoreTarget(null)
            setNotice(message ?? null)
          }}
        />
      )}
    </Card>
  )
}

function BackupDiff({ backup, close }: { backup: ConfigBackupInfo; close: () => void }) {
  const { t } = useTranslation()
  const current = useConfigRaw()
  const content = useConfigBackupContent(backup.name)
  const lines = useMemo(
    () => (current.data && content.data ? computeLcsDiff(current.data, content.data) : []),
    [current.data, content.data],
  )
  const error = current.error ?? content.error
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="max-h-[80vh] max-w-3xl">
        <DialogHeader>
          <DialogTitle className="text-sm">{t('config.backupsDiffTitle')}</DialogTitle>
          <DialogDescription className="break-all text-xs">
            {backup.name} — {t('config.backupsDiffDesc')}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="break-all text-xs text-status-error">
            {t('config.backupsDiffFailed', { error: error.message })}
          </p>
        ) : current.isPending || content.isPending ? (
          <p role="status">{t('config.backupsDiffLoading')}</p>
        ) : lines.some((line) => line.type !== 'equal') ? (
          <ScrollArea className="h-[50vh] rounded-lg border font-mono text-xs">
            {lines.map((line, index) => (
              <div
                key={index}
                className={`whitespace-pre-wrap break-all px-3 py-0.5 ${
                  line.type === 'added'
                    ? 'diff-line-add bg-status-running/10 text-status-running'
                    : line.type === 'removed'
                      ? 'diff-line-remove bg-status-error/10 text-status-error'
                      : 'text-muted-foreground'
                }`}
              >
                <span className="inline-block w-4 select-none">
                  {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                </span>
                {line.text || '\u00A0'}
              </div>
            ))}
          </ScrollArea>
        ) : (
          <p>{t('config.diffNoChanges')}</p>
        )}
      </DialogContent>
    </Dialog>
  )
}
