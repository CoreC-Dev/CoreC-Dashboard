import { useTranslation } from 'react-i18next'
import { writePreview } from '@/api/writePreview'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { writeType } from '@/lib/writeValidation'
import type { DataPoint, DeadLetterEntry, WriteCommand } from '@/types/models'

export function commandLabel(cmd: WriteCommand) {
  const prefix = `[${cmd.driver}${cmd.device ? `/${cmd.device}` : ''}]`
  return `${prefix} ${cmd.tag} = ${JSON.stringify(cmd.value)} (${writeType(cmd.type)})`
}

export function Attempts({ entry, retries }: { entry: DeadLetterEntry; retries?: number }) {
  const { t } = useTranslation()
  if (entry.transport)
    return (
      <span>
        {t('write.ingressDrop')} · {entry.transport}
      </span>
    )
  if (!entry.attempts) return <span>{t('write.noAttempt')}</span>
  return (
    <span>
      {t('write.attempts', { count: entry.attempts })}
      {retries !== undefined && (
        <> · {entry.attempts > retries ? t('write.reachedLimit') : t('write.stoppedEarly')}</>
      )}
    </span>
  )
}

interface ConfirmationProps {
  command: WriteCommand | null
  current?: DataPoint
  pending?: boolean
  onCancel: () => void
  onConfirm: () => void
  batch?: readonly WriteCommand[]
  entries?: readonly DeadLetterEntry[]
  retries?: number
  alerts?: boolean
}

export function WriteConfirmation({
  command,
  current,
  pending,
  onCancel,
  onConfirm,
  batch,
  entries,
  retries,
  alerts,
}: ConfirmationProps) {
  const { t } = useTranslation()
  if (!command) return null
  const commands = batch ?? [command]
  const target = writePreview(command)?.target
  const title = batch
    ? t(entries ? 'alerts.replaySelectedTitle' : 'write.batchConfirmTitle', {
        count: commands.length,
      })
    : t(alerts ? 'alerts.replayOneTitle' : 'write.confirmWriteTitle')
  const action = batch
    ? t(entries ? 'alerts.replaySelectedConfirm' : 'write.batchConfirm')
    : t(entries ? 'write.replayConfirm' : 'write.confirmWrite')
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onCancel()
      }}
    >
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            <strong className="block text-foreground">{target?.label}</strong>
            {batch && t('write.batchConfirmDesc', { count: commands.length })} {t('write.once')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ol className="grid min-w-0 gap-2 text-sm">
          {commands.map((cmd, index) => {
            const preview = writePreview(cmd)
            const point = preview?.destination.current ?? current
            const dest = preview?.destination
            const entry = entries?.[index]
            const unit = point?.metadata?.unit
            return (
              <li
                key={`${index}:${cmd.driver}:${cmd.device}:${cmd.tag}`}
                className="rounded-lg border border-border p-3 space-y-1"
              >
                <strong className="font-mono whitespace-pre-wrap">{commandLabel(cmd)}</strong>
                <div>
                  {t('write.device')}: {cmd.device || t('write.driverRoute')} · {dest?.address}
                </div>
                <div>
                  {t('write.current')}:{' '}
                  {point ? (
                    <>
                      {JSON.stringify(point.value)} {unit} ·{' '}
                      {new Date(point.timestamp).toLocaleString()}{' '}
                      {(point.quality !== 0 || point.is_stale) && t('write.unreliable')}
                    </>
                  ) : (
                    t('write.noReadback')
                  )}
                </div>
                <div>
                  {t('write.targetValue')}:{' '}
                  <b className="whitespace-pre-wrap">{JSON.stringify(cmd.value)}</b> ·{' '}
                  {t(cmd.raw ? 'write.raw' : 'write.engineering')} {!cmd.raw && unit}
                </div>
                {dest && (
                  <div>
                    {t('write.rawEstimate')}: {JSON.stringify(preview.raw)} ·{' '}
                    {t('write.transform', { scale: dest.scale, offset: dest.offset })} · {dest.type}
                  </div>
                )}
                {entry && (
                  <div className="border-t pt-2 text-xs">
                    <p>{t('alerts.replayOneDesc', { error: entry.error })}</p>
                    <p>
                      {t('write.lastFailure', { time: new Date(entry.failed_at).toLocaleString() })}
                    </p>
                    <Attempts entry={entry} retries={retries} />
                  </div>
                )}
              </li>
            )
          })}
        </ol>
        {entries && <p className="text-sm">{t('write.replayNotice')}</p>}
        <p className="text-sm font-medium">{t('write.confirmWarning')}</p>
        <AlertDialogFooter className="gap-2">
          <AlertDialogCancel disabled={pending}>{t('common.cancel')}</AlertDialogCancel>
          <Button variant="destructive" onClick={onConfirm} disabled={pending}>
            {action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
