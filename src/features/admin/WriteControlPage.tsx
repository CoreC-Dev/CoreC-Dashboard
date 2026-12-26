import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { isUnauthorized } from '@/api/connectionProbe'
import { useDeadLetters, useDrivers } from '@/api/hooks'
import { canAddress, loadDestinations } from '@/api/writePreview'
import { captureWriteTarget } from '@/api/writeTarget'
import { BatchWritePanel } from '@/components/admin/BatchWritePanel'
import { WriteReceipts } from '@/components/admin/WriteReceipts'
import { DeadLetterReplayList } from '@/components/monitor/DeadLetterReplayList'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { instancePaths } from '@/lib/instancePaths'
import { validWriteQueue } from '@/lib/writeQueue'
import { useConnectionStore } from '@/stores/connectionStore'

export function WriteControlPage() {
  const { t } = useTranslation()
  const paths = instancePaths(useParams().id)
  const [params, setParams] = useSearchParams()
  const source = params.get('source') === 'ingress' ? 'ingress' : 'engine'
  const [batch, setBatch] = useState(false)
  const drivers = useDrivers()
  const connected = useConnectionStore((state) => state.isConnected)
  const inventory = drivers.data?.drivers
  const eligible = Array.isArray(inventory) && inventory.some(canAddress)
  const destinations = useQuery({
    queryKey: ['writeDestinations'],
    queryFn: () => loadDestinations(captureWriteTarget()),
    enabled: connected && eligible && !drivers.isError,
    retry: false,
    refetchInterval: 30_000,
  })
  const queue = useDeadLetters(source)
  const records =
    !isUnauthorized(queue.error) && validWriteQueue(queue.data) ? queue.data : undefined
  const stale =
    drivers.isError ||
    (drivers.isSuccess && !Array.isArray(inventory)) ||
    !connected ||
    (eligible && destinations.isError)
  const updated = destinations.dataUpdatedAt || drivers.dataUpdatedAt
  const loading = drivers.isLoading || (eligible && destinations.isLoading)
  const available = destinations.data && destinations.data.length > 0 && (eligible || stale)
  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-xl font-semibold">{t('write.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('write.subtitle')}</p>
      </header>
      {loading && <p role="status">{t('common.loading')}</p>}
      {(stale || (!loading && !available)) && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 p-4">
            {stale ? (
              <p role="alert">
                {t('write.stale', { time: updated ? new Date(updated).toLocaleString() : '—' })}
              </p>
            ) : (
              <p>{t('write.noTargets')}</p>
            )}
            {paths && (
              <Link to={paths.drivers} className="text-primary underline">
                {t('write.connectDriver')}
              </Link>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={!connected || drivers.isFetching || destinations.isFetching}
              onClick={() => {
                void drivers.refetch()
                if (eligible) void destinations.refetch()
              }}
            >
              {t('common.retry')}
            </Button>
          </CardContent>
        </Card>
      )}
      {available && destinations.data && (
        <>
          <div className="flex flex-wrap gap-2">
            {[false, true].map((mode) => (
              <Button
                type="button"
                key={String(mode)}
                aria-pressed={batch === mode}
                variant={mode === batch ? 'default' : 'outline'}
                size="sm"
                onClick={() => setBatch(mode)}
              >
                {t(mode ? 'write.modeBatch' : 'write.modeSingle')}
              </Button>
            ))}
          </div>
          <BatchWritePanel
            key={String(batch)}
            options={destinations.data}
            single={!batch}
            disabled={stale}
          />
        </>
      )}
      <WriteReceipts />
      <div className="flex flex-wrap gap-2">
        {(['engine', 'ingress'] as const).map((item) => (
          <Button
            key={item}
            size="sm"
            aria-pressed={source === item}
            variant={source === item ? 'default' : 'outline'}
            onClick={() => {
              const next = new URLSearchParams(params)
              next.set('source', item)
              setParams(next)
            }}
          >
            {t(item === 'engine' ? 'write.dlqSourceEngine' : 'write.dlqSourceIngress')}
          </Button>
        ))}
      </div>
      <DeadLetterReplayList
        key={source}
        source={source}
        deadLetters={records?.failed_writes ?? []}
        commandRetryCount={records?.command_retry_count}
        dataUpdatedAt={records ? queue.dataUpdatedAt : undefined}
        isLoading={queue.isLoading}
        isError={!connected || queue.isError || (!queue.isPending && !records)}
        isFetching={queue.isFetching}
        error={queue.error}
        onRefresh={() => void queue.refetch()}
      />
    </div>
  )
}
