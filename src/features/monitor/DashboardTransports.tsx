import { Sparkles } from 'lucide-react'
import { memo, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getActiveConnection } from '@/api/activeConnection'
import { AiTaskPanel } from '@/components/ai/AiTaskPanel'
import { Button } from '@/components/ui/button'
import { ConnStateLabel } from '@/lib/constants'
import { createRequestId } from '@/lib/randomId'
import { useAiTaskStore } from '@/stores/aiTaskStore'
import type { AiTaskRequest } from '@/types/aiTask'
import type { TransportStatus } from '@/types/models'
import type { Delivery } from '@/types/transport'

const counters = [
  'enqueued',
  'primary',
  'fallback_attempted',
  'fallback_delivered',
  'buffered',
  'replayed',
  'dropped',
] as const

function useTransportFormat() {
  const { t, i18n } = useTranslation()
  const language = i18n.language
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return useMemo(
    () => ({
      t,
      number: new Intl.NumberFormat(language).format,
      time: (at: string) => (
        <time dateTime={at} title={at} className="tnum">
          {new Date(at).toLocaleString(language, { timeZone })}
        </time>
      ),
    }),
    [language, timeZone, t],
  )
}

type TransportFormat = ReturnType<typeof useTransportFormat>
type DeliveryEventProps = NonNullable<Delivery['events']>[number] & { format: TransportFormat }

const DeliveryEvent = memo(function DeliveryEvent({
  at,
  kind,
  points,
  format,
}: DeliveryEventProps) {
  const { t, time } = format
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5">
      {time(at)}
      <span className="font-medium">{t(`dashboard.delivery.events.${kind}`)}</span>
      <span className="tnum">{t('dashboard.delivery.points', { count: points })}</span>
    </li>
  )
})

const DeliveryDetails = memo(function DeliveryDetails({
  delivery,
  format,
}: {
  delivery: Delivery
  format: TransportFormat
}) {
  const { t, time, number } = format
  const { since, fallback, events } = delivery
  return (
    <div className="mt-3 border-t pt-3 text-xs">
      <div className="flex flex-wrap justify-between gap-1 text-muted-foreground">
        <span>
          {t('dashboard.delivery.since')} {time(since)}
        </span>
        {fallback && (
          <span className="break-all">{t('dashboard.delivery.fallback', { name: fallback })}</span>
        )}
      </div>
      <dl className="my-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {counters.map((key) => (
          <div key={key}>
            <dt className="text-muted-foreground">{t(`dashboard.delivery.counts.${key}`)}</dt>
            <dd
              className={`mt-1 break-all text-sm font-semibold tnum ${key === 'dropped' && delivery.dropped > 0 ? 'text-status-error' : ''}`}
            >
              {number(delivery[key])}
            </dd>
          </div>
        ))}
      </dl>
      {events?.length ? (
        <details>
          <summary className="cursor-pointer rounded py-2 font-medium focus-visible:outline-2 focus-visible:outline-primary">
            {t('dashboard.delivery.recent')} ·{' '}
            {t(`dashboard.delivery.events.${events[events.length - 1].kind}`)}
          </summary>
          <p className="mb-2 text-muted-foreground">{t('dashboard.delivery.historyHint')}</p>
          <ol className="border-l pl-3">
            {events.map(({ at, kind, points }) => (
              <DeliveryEvent
                key={`${at}-${kind}`}
                at={at}
                kind={kind}
                points={points}
                format={format}
              />
            ))}
          </ol>
        </details>
      ) : (
        <p className="text-muted-foreground">{t('dashboard.delivery.noEvents')}</p>
      )}
    </div>
  )
})

function DiagnoseDelivery({ name }: { name: string }) {
  const { t } = useTranslation()
  const previous = useRef<AiTaskRequest | null>(null)
  const [request, setRequest] = useState<AiTaskRequest | null>(null)
  function open() {
    const connection = getActiveConnection()
    if (!connection) return
    const last = previous.current
    const state = last && useAiTaskStore.getState().tasks[last.taskId]?.state
    // Reopening a finished diagnosis must not send another model request.
    if (
      last &&
      last.instanceId === connection.instanceId &&
      last.connectionId === connection.baseUrl &&
      last.target.name === name &&
      (state === 'done' ||
        state === 'running' ||
        state === 'error' ||
        (state === 'cancelled' && useAiTaskStore.getState().tasks[last.taskId]?.result))
    ) {
      setRequest(last)
      return
    }
    previous.current = {
      taskId: `diagnose-${createRequestId()}`,
      kind: 'diagnose',
      instanceId: connection.instanceId,
      connectionId: connection.baseUrl,
      target: { kind: 'transport', name },
      createdAt: new Date().toISOString(),
    }
    setRequest(previous.current)
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="text-xs"
        onClick={open}
        aria-label={`${t('dashboard.delivery.diagnose')}: ${name}`}
      >
        <Sparkles aria-hidden="true" className="size-3.5" />
        {t('dashboard.delivery.diagnose')}
      </Button>
      {request && (
        <AiTaskPanel
          open
          request={request}
          title={t('aiTask.panelTitle', { name })}
          onOpenChange={(open) => {
            if (!open) setRequest(null)
          }}
        />
      )}
    </>
  )
}

type TransportCardProps = Pick<
  TransportStatus,
  'name' | 'type' | 'state' | 'published' | 'failed' | 'queue_size' | 'delivery'
> & { format: TransportFormat }

const TransportCard = memo(function TransportCard({
  name,
  type,
  state,
  published,
  failed,
  queue_size,
  delivery,
  format,
}: TransportCardProps) {
  const { t, number } = format
  const status = ConnStateLabel[state]
  return (
    <li className="min-w-0 rounded-2xl border border-border/70 bg-background/60 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="break-all text-sm font-semibold">{name}</h3>
        <span className="font-mono text-xs text-muted-foreground">{type}</span>
        <span className="mr-auto inline-flex items-center gap-1.5 text-xs">
          <span className={`size-2 rounded-full ${status?.dotColor ?? 'bg-muted'}`} />
          {t(status?.key ?? 'common.unknown')}
        </span>
        <DiagnoseDelivery name={name} />
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 text-xs text-muted-foreground tnum">
        <span>
          {t('transports.published')}: {number(published)}
        </span>
        <span>
          {t('transports.failed')}: {number(failed)}
        </span>
        <span>
          {t('transports.queueSize')}: {number(queue_size)}
        </span>
      </div>
      {delivery ? (
        <DeliveryDetails delivery={delivery} format={format} />
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">{t('dashboard.delivery.unavailable')}</p>
      )}
    </li>
  )
})

type TransportListProps = { transports: readonly TransportStatus[] }

const TransportList = memo(function TransportList({
  transports,
  format,
}: TransportListProps & { format: TransportFormat }) {
  return (
    <>
      {transports.some((row) => row.delivery) && (
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          {format.t('dashboard.delivery.hint')}
        </p>
      )}
      <ul className="grid items-start gap-3 xl:grid-cols-2">
        {transports.map((row) => (
          <TransportCard
            key={row.name}
            name={row.name}
            type={row.type}
            state={row.state}
            published={row.published}
            failed={row.failed}
            queue_size={row.queue_size}
            delivery={row.delivery}
            format={format}
          />
        ))}
      </ul>
    </>
  )
})

export function DashboardTransports({ transports }: TransportListProps) {
  const format = useTransportFormat()
  return <TransportList transports={transports} format={format} />
}
