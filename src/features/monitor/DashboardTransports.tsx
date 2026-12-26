import { Sparkles } from 'lucide-react'
import { useRef, useState } from 'react'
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

function DeliveryDetails({ delivery }: { delivery: Delivery }) {
  const { t, i18n } = useTranslation()
  const { since, fallback, events } = delivery
  const time = (at: string) => (
    <time dateTime={at} title={at} className="tnum">
      {new Date(at).toLocaleString(i18n.language)}
    </time>
  )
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
              {delivery[key].toLocaleString(i18n.language)}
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
              <li
                key={`${at}-${kind}`}
                className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5"
              >
                {time(at)}
                <span className="font-medium">{t(`dashboard.delivery.events.${kind}`)}</span>
                <span className="tnum">{t('dashboard.delivery.points', { count: points })}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : (
        <p className="text-muted-foreground">{t('dashboard.delivery.noEvents')}</p>
      )}
    </div>
  )
}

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

export function DashboardTransports({ transports }: { transports: TransportStatus[] }) {
  const { t, i18n } = useTranslation()
  return (
    <>
      {transports.some((row) => row.delivery) && (
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          {t('dashboard.delivery.hint')}
        </p>
      )}
      <ul className="grid items-start gap-3 xl:grid-cols-2">
        {transports.map((row) => {
          const status = ConnStateLabel[row.state]
          return (
            <li
              key={row.name}
              className="min-w-0 rounded-2xl border border-border/70 bg-background/60 p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="break-all text-sm font-semibold">{row.name}</h3>
                <span className="font-mono text-xs text-muted-foreground">{row.type}</span>
                <span className="mr-auto inline-flex items-center gap-1.5 text-xs">
                  <span className={`size-2 rounded-full ${status?.dotColor ?? 'bg-muted'}`} />
                  {t(status?.key ?? 'common.unknown')}
                </span>
                <DiagnoseDelivery name={row.name} />
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 text-xs text-muted-foreground tnum">
                <span>
                  {t('transports.published')}: {row.published.toLocaleString(i18n.language)}
                </span>
                <span>
                  {t('transports.failed')}: {row.failed.toLocaleString(i18n.language)}
                </span>
                <span>
                  {t('transports.queueSize')}: {row.queue_size.toLocaleString(i18n.language)}
                </span>
              </div>
              {row.delivery ? (
                <DeliveryDetails delivery={row.delivery} />
              ) : (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t('dashboard.delivery.unavailable')}
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
