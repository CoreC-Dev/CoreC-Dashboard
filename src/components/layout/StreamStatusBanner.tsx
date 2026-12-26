import { AlertOctagon, AlertTriangle, RefreshCw } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/cn'
import { instancePaths } from '@/lib/instancePaths'
import { deriveBanner, deriveRateLimited, useWsStatusStore } from '@/stores/wsStatusStore'

/** Shows interrupted subscriptions separately from client-side frame drops. */
export const StreamStatusBanner: React.FC = () => {
  const { t, i18n } = useTranslation()
  const paths = instancePaths(useParams().id)
  const banner = useWsStatusStore((s) => deriveBanner(s.streams))
  const rateLimited = useWsStatusStore((s) => deriveRateLimited(s.streams))

  if (!banner && !rateLimited) return null

  const retryRejected = () => useWsStatusStore.getState().retryRejectedStreams()

  return (
    <div className="flex flex-col gap-2 mb-3" role="status">
      {banner && (
        <div
          key={banner.kind}
          className={cn(
            'banner-enter flex flex-wrap items-center gap-2.5 rounded-xl border px-4 py-2.5 text-sm',
            banner.kind === 'rejected'
              ? 'border-status-error/40 bg-status-error/10 text-status-error'
              : 'border-status-warning/40 bg-status-warning/10 text-status-warning',
          )}
        >
          {banner.kind === 'rejected' ? (
            <AlertOctagon className="w-4 h-4 shrink-0" aria-hidden />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
          )}
          <span className="min-w-0 flex-1 basis-44">
            {banner.kind === 'rejected'
              ? t('monitor.streamBannerRejected')
              : t(
                  banner.neverOpened
                    ? 'monitor.streamBannerUnavailable'
                    : 'monitor.streamBannerDisconnected',
                )}
            {banner.lastActivityAt > 0 &&
              ` ${t('monitor.streamLastFrame', {
                time: new Date(banner.lastActivityAt).toLocaleString(i18n.language),
              })}`}
          </span>
          {paths && (
            <Link className="underline" to={paths.diagnostics}>
              {t('nav.diagnostics')}
            </Link>
          )}
          {banner.kind === 'rejected' && (
            <Button
              variant="outline"
              size="sm"
              onClick={retryRejected}
              className="h-7 px-2.5 ml-auto shrink-0 text-xs border-status-error/40 text-status-error hover:bg-status-error/10 hover:text-status-error"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden />
              <span>{t('monitor.streamRetry')}</span>
            </Button>
          )}
        </div>
      )}
      {rateLimited && (
        <div className="banner-enter flex items-center gap-2.5 rounded-xl border border-status-warning/40 bg-status-warning/10 px-4 py-2.5 text-sm text-status-warning">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
          <span className="min-w-0">{t('monitor.streamRateLimited')}</span>
        </div>
      )}
    </div>
  )
}
