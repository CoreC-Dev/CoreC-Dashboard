import { useTranslation } from 'react-i18next'
import type { WriteReceipt } from '@/api/writeReceipts'
import { commandLabel } from '@/components/admin/WriteConfirmation'
import { WriteHistoryLink } from '@/components/admin/WriteHistoryLink'
import { useWriteReceipts } from '@/hooks/useWriteRun'
import { writeErrorMessage } from '@/lib/writeValidation'

export function ReceiptStatus({ receipt }: { receipt: WriteReceipt }) {
  const { t } = useTranslation()
  const { state, error, command, time } = receipt
  return (
    <div className="space-x-2 text-xs [overflow-wrap:anywhere]">
      <time>{new Date(time).toLocaleString()}</time>
      <strong className={state === 'confirmed' ? 'text-status-running' : 'text-foreground'}>
        {error
          ? writeErrorMessage(error, t)
          : t(state === 'confirmed' ? 'write.driverConfirmed' : `write.${state}`)}
      </strong>
      {state !== 'unsent' && state !== 'waiting' && <WriteHistoryLink command={command} />}
    </div>
  )
}

export function WriteReceipts({ replayOnly }: { replayOnly?: boolean }) {
  const { t } = useTranslation()
  const receipts = useWriteReceipts()
  const visible = replayOnly ? receipts.filter((row) => row.replayKey) : receipts
  if (!visible.length) return null
  const groups = new Map<string, WriteReceipt[]>()
  for (const row of visible) {
    const rows = groups.get(row.group) ?? []
    rows.push(row)
    groups.set(row.group, rows)
  }
  return (
    <section className="rounded-xl border border-border p-3 space-y-2 text-sm [overflow-wrap:anywhere]">
      <h2 className="font-semibold">{t('write.receipts')}</h2>
      <p className="text-xs text-muted-foreground">{t('write.receiptScope')}</p>
      {Array.from(groups, ([id, rows], index) => {
        const confirmed = rows.filter((r) => r.state === 'confirmed').length
        const rejected = rows.filter((r) => r.state === 'rejected').length
        const unknown = rows.filter((r) => r.state === 'unknown').length
        const unsent = rows.filter((r) => r.state === 'unsent').length
        const summary = t('write.summary', {
          confirmed,
          rejected,
          unknown,
          unsent,
          pending: rows.length - confirmed - rejected - unknown - unsent,
        })
        return (
          <details key={id} open={index === 0}>
            <summary className="cursor-pointer">
              <span role="status">{summary}</span> · <code>{id.slice(0, 8)}</code>
            </summary>
            <ol className="divide-y divide-border max-h-72 overflow-y-auto">
              {rows.map((row, i) => (
                <li key={row.requestId} className="py-2">
                  <div className="font-mono text-xs whitespace-pre-wrap">
                    {i + 1}. {commandLabel(row.command)} ·{' '}
                    {t(row.command.raw ? 'write.raw' : 'write.engineering')}
                  </div>
                  <ReceiptStatus receipt={row} />
                </li>
              ))}
            </ol>
          </details>
        )
      })}
    </section>
  )
}
