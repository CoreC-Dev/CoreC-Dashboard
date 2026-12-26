import { Plus, Trash2 } from 'lucide-react'
import { type FormEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { WriteDestination } from '@/api/writePreview'
import { WriteConfirmation } from '@/components/admin/WriteConfirmation'
import { type DraftRow, destinationFor, WriteFields } from '@/components/admin/WriteControlParts'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useWriteRun } from '@/hooks/useWriteRun'
import { validateValue } from '@/lib/writeValidation'
import type { WriteCommand } from '@/types/models'

const MAX_ROWS = 20
const emptyRow = (id: number): DraftRow => ({ id, driver: '', device: '', tag: '', value: '' })

/** Single and batch use the same inputs, target resolution and immutable command preview. */
export function BatchWritePanel({
  options,
  single,
  disabled = false,
}: {
  options: WriteDestination[]
  single?: boolean
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const [rows, setRows] = useState(() => [emptyRow(0)])
  const [submitted, setSubmitted] = useState(false)
  const nextId = useRef(1)
  const run = useWriteRun(disabled)
  const busy = disabled || run.pending || !!run.approval

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setSubmitted(true)
    const form = event.currentTarget
    const commands: WriteCommand[] = []
    for (const row of rows) {
      const dest = destinationFor(row, options)
      if (!dest || validateValue(row.value, dest.type, t)) {
        requestAnimationFrame(() =>
          form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
        )
        return
      }
      commands.push({
        driver: row.driver,
        device: dest.device,
        tag: row.tag,
        type: dest.type,
        value: row.value,
      })
    }
    void run.stage(commands, !single)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(single ? 'write.dispatch' : 'write.batchTitle')}</CardTitle>
        <CardDescription>{t(single ? 'write.once' : 'write.batchDesc')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} noValidate>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            {rows.map((row, i) => (
              <div className="flex gap-2" key={row.id}>
                <div className="flex-1 min-w-0">
                  <WriteFields
                    row={row}
                    options={options}
                    submitted={submitted}
                    index={single ? undefined : i + 1}
                    change={(next) => setRows(rows.map((r) => (r.id === row.id ? next : r)))}
                  />
                </div>
                {!single && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t('write.batchRemoveRow')}
                    disabled={rows.length === 1}
                    onClick={() => setRows(rows.filter((r) => r.id !== row.id))}
                  >
                    <Trash2 />
                  </Button>
                )}
              </div>
            ))}
            <div className="flex flex-wrap gap-2 justify-end">
              {!single && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={rows.length >= MAX_ROWS}
                  onClick={() => setRows([...rows, emptyRow(nextId.current++)])}
                >
                  <Plus />
                  {t('write.batchAddRow')}
                </Button>
              )}
              <Button type="submit">
                {run.pending
                  ? t('common.loading')
                  : t(single ? 'write.submit' : 'write.batchSubmit')}
              </Button>
            </div>
          </fieldset>
          {run.error && (
            <p role="alert" className="mt-2 text-sm text-status-error">
              {run.error}
            </p>
          )}
        </form>
        <WriteConfirmation
          command={run.approval?.commands[0] ?? null}
          batch={!single ? run.approval?.commands : undefined}
          onConfirm={run.confirm}
          onCancel={run.cancel}
          pending={run.pending}
        />
      </CardContent>
    </Card>
  )
}
