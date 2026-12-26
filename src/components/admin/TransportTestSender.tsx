import { AlertCircle, CheckCircle2, Loader2, SendHorizonal } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { ApiError } from '@/api/client'
import { useTransportTest } from '@/api/hooks'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import type { TransportStatus } from '@/types/transport'

type Target = Pick<TransportStatus, 'name' | 'type' | 'endpoint' | 'test_target' | 'test_target_id'>

// Paths, query strings and user information can contain credentials.
function publicHost(endpoint?: string) {
  if (!endpoint) return ''
  try {
    return new URL(endpoint.includes('://') ? endpoint : `tcp://${endpoint}`).host
  } catch {
    return ''
  }
}

export function TransportTestSender({ transport }: { transport: Target }) {
  const generation = getConnectionGeneration()
  const { name, type, endpoint, test_target, test_target_id } = transport
  const key = JSON.stringify([generation, name, type, endpoint, test_target, test_target_id])
  return <ConfirmedSender key={key} transport={transport} generation={generation} />
}

function ConfirmedSender({ transport, generation }: { transport: Target; generation: number }) {
  const { t } = useTranslation()
  const { mutate, isPending, data, error } = useTransportTest()
  const { name, type, endpoint, test_target_id: targetId } = transport
  const notify = type === 'notify'
  const receiver = notify ? transport.test_target : publicHost(endpoint)
  const site = publicHost(getActiveConnection()?.baseUrl)
  const current = generation === getConnectionGeneration()
  const available = current && site && receiver?.trim() && (!notify || targetId?.trim())
  const sent = notify && data?.ok && data.outcome === 'sent'
  const accepted = !notify && data?.ok && data.outcome === 'accepted'
  const feedback = () => {
    if (error instanceof ApiError && error.status === 409) return t('transports.testChanged')
    if (sent) return t('transports.testPointSent')
    if (accepted) return t('transports.testAccepted')
    if (notify && data?.ok === false && data.outcome === 'suppressed')
      return t('transports.testSuppressed')
    if (notify && data?.ok === false && data.outcome === 'rejected')
      return t('transports.testRejected')
    return t('transports.testUnknown')
  }

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="transport-test-sender">
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="outline" type="button" size="sm" disabled={isPending || !available}>
            {isPending ? (
              <Loader2 className="mr-1.5 size-4 animate-spin" />
            ) : (
              <SendHorizonal className="mr-1.5 size-4" />
            )}
            {notify ? t('transports.testNotification') : t('transports.testPoint')}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent className="max-h-[90dvh] overflow-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('transports.testTitle')}</AlertDialogTitle>
            <AlertDialogDescription className="break-all">
              {t('transports.testTarget', {
                site,
                name,
                channel: notify ? endpoint || type : type,
                receiver,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm">
            {notify ? t('transports.testImpact') : t('transports.testDataImpact')}
          </p>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={isPending || !available}
              onClick={() => {
                if (!isPending && available) mutate({ name, type, endpoint, targetId, generation })
              }}
            >
              {t('transports.testConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div role="status" className="min-w-0 break-words text-xs">
        {!available ? (
          t('transports.testUnavailable')
        ) : isPending ? (
          t('transports.testPending')
        ) : data || error ? (
          <span className="inline-flex items-start gap-1.5">
            {sent || accepted ? (
              <CheckCircle2 className="size-4 shrink-0 text-status-running" />
            ) : (
              <AlertCircle className="size-4 shrink-0 text-status-warning" />
            )}
            {feedback()}
          </span>
        ) : null}
      </div>
    </div>
  )
}
