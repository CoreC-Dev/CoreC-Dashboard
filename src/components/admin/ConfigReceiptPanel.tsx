import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import { ApiError } from '@/api/client'
import { persistConfig } from '@/api/endpoints'
import { configMutation, readConfigSnapshot, recordReceipt } from '@/api/hooks/configDocument'
import { Button } from '@/components/ui/button'
import type { ConfigReceipt } from '@/types/configDocument'

/** A write receipt belongs to the instance's QueryClient, not to either editable draft. */
export function ConfigReceiptPanel() {
  const { t } = useTranslation()
  const local = useQuery<ConfigReceipt>({ queryKey: ['configReceipt'], queryFn: skipToken })
  // Subscribe without adding a second request to the editor's refresh cycle.
  const source = useQuery({ queryKey: ['configsRaw'], queryFn: readConfigSnapshot, enabled: false })
  const latest = source.data?.metadata?.receipt
  const receipt =
    source.dataUpdatedAt > local.dataUpdatedAt
      ? (latest ?? (source.data?.etag === local.data?.etag ? local.data : undefined))
      : (local.data ?? latest)
  if (!receipt) return null
  const { apply, persistence, backup, backupName, restart, etag } = receipt
  const failed = persistence === 'failed' || persistence === 'no-path'
  const fields = [
    [t('configReceipt.runtime'), t(`configReceipt.apply.${apply ?? 'unknown'}`)],
    [
      t('configReceipt.restart'),
      restart ? restart.join(', ') || t('configReceipt.none') : t('configReceipt.unknown'),
    ],
    [t('configReceipt.disk'), t(`configReceipt.persistence.${persistence ?? 'unknown'}`)],
    [
      t('configReceipt.backupTitle'),
      `${t(`configReceipt.backup.${backup ?? 'unknown'}`)} ${backupName ?? ''}`,
    ],
  ]
  return (
    <section
      className="space-y-2 rounded-lg border bg-card p-3 text-xs [overflow-wrap:anywhere]"
      aria-label={t('configReceipt.title')}
    >
      <h2 className="font-semibold">
        {t('configReceipt.title')} {etag}
      </h2>
      <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4" aria-live="polite">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {backup === 'failed' && (
        <p role="alert" className="text-status-warning">
          {t('configReceipt.backupFailed')}
        </p>
      )}
      {failed && (
        <p role="alert" className="font-semibold text-status-error">
          {t('configReceipt.unsaved')}
        </p>
      )}
      {persistence === 'failed' &&
        etag &&
        source.data?.metadata?.capabilities.includes('persist-retry') && (
          <PersistRetry key={etag} etag={etag} />
        )}
    </section>
  )
}

function PersistRetry({ etag }: { etag: string }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const pending = useRef(false)
  const generation = getConnectionGeneration()
  const retry = useMutation({
    ...configMutation(async ({ ifMatch }: { ifMatch: string }) => {
      const receipt = await persistConfig(ifMatch)
      if (
        receipt?.etag !== ifMatch ||
        receipt.persistence !== 'saved' ||
        receipt.apply !== 'not-applied'
      ) {
        throw new ApiError(0, 'Missing persistence receipt')
      }
      return receipt
    }),
    onSuccess: (receipt) => {
      recordReceipt(client, receipt)
      void client.invalidateQueries({ queryKey: ['configBackups'] })
    },
  })
  const rejected = retry.error instanceof ApiError && retry.error.status === 503
  const disabled = retry.isPending || (retry.isError && !rejected)
  return (
    <div className="space-y-1">
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={async () => {
          if (pending.current || disabled || generation !== getConnectionGeneration()) return
          pending.current = true
          try {
            await retry.mutateAsync({ ifMatch: etag, generation })
          } catch {
            // A stale or unknown outcome needs a fresh read, never another reload.
          } finally {
            pending.current = false
          }
        }}
      >
        {t('configReceipt.retry')}
      </Button>
      {retry.isError && (
        <p role="alert">{t(rejected ? 'configReceipt.failedAgain' : 'configReceipt.verify')}</p>
      )}
    </div>
  )
}
