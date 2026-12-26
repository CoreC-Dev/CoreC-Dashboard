import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { WriteConfirmation } from '@/components/admin/WriteConfirmation'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { useWriteRun } from '@/hooks/useWriteRun'
import { normalizeWriteCommand } from '@/lib/writeValidation'
import type { DeadLetterEntry } from '@/types/models'

export type QueueSource = 'engine' | 'ingress'
export function dlqKeyOf(dl: DeadLetterEntry, source: QueueSource = 'engine') {
  const { driver, device, tag, type, value, raw } = dl.command
  return JSON.stringify([
    source,
    driver,
    device ?? '',
    tag,
    type,
    value,
    !!raw,
    dl.failed_at,
    dl.attempts,
    dl.transport,
  ])
}

export const cleanCommandOf = (dl: DeadLetterEntry) => normalizeWriteCommand(dl.command)

export function DeadLetterReplayDialogs({
  run,
  alerts,
  retries,
  onConfirmed,
}: {
  run: ReturnType<typeof useWriteRun>
  alerts: boolean
  retries?: number
  onConfirmed: () => void
}) {
  const approval = run.approval
  return (
    <WriteConfirmation
      command={approval?.commands[0] ?? null}
      entries={approval?.entries}
      retries={retries}
      alerts={alerts}
      batch={approval?.batch ? approval.commands : undefined}
      onCancel={run.cancel}
      pending={run.pending}
      onConfirm={() => {
        onConfirmed()
        void run.confirm()
      }}
    />
  )
}

export function HideDeadLetters({
  keys,
  hide,
}: {
  keys: string[]
  hide: (keys: string[]) => void
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState<string[] | null>(null)
  return (
    <>
      <Button variant="outline" size="sm" disabled={!keys.length} onClick={() => setPending(keys)}>
        {t('write.clearAll')}
      </Button>
      <AlertDialog
        open={!!pending}
        onOpenChange={(open) => {
          if (!open) setPending(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('write.clearAllConfirm')}</AlertDialogTitle>
            <AlertDialogDescription>{t('write.clearAllDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => hide(pending ?? [])}>
              {t('write.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
