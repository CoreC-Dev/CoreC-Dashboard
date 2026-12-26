import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TagStreamState } from '@/hooks/useTagExplorerStream'
import { TAG_SNAPSHOT_POLL_MS } from '@/lib/tagExplorer'

export function TagFreshness({
  stream,
  updatedAt,
  snapshotFailed,
  partial,
}: {
  stream: TagStreamState
  updatedAt: number
  snapshotFailed: boolean
  partial: boolean
}) {
  const { t } = useTranslation()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000)
    return () => window.clearInterval(timer)
  }, [])
  const { status, lastFrameAt, receivedSinceOpen } = stream
  const quiet = lastFrameAt !== null && now - lastFrameAt > TAG_SNAPSHOT_POLL_MS
  const streaming = status === 'open' && receivedSinceOpen && !quiet
  const state =
    status === 'connecting'
      ? 'tags.connecting'
      : status !== 'open'
        ? 'tags.disconnected'
        : !receivedSinceOpen
          ? 'tags.waiting'
          : quiet
            ? 'tags.quiet'
            : 'tags.streaming'
  return (
    <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-medium">{t(state)}</span>
        {lastFrameAt !== null && (
          <span>{t('tags.lastFrame', { time: new Date(lastFrameAt).toLocaleString() })}</span>
        )}
        {updatedAt > 0 ? (
          <span>{t('tags.snapshotTime', { time: new Date(updatedAt).toLocaleString() })}</span>
        ) : (
          <span>{t('tags.noSnapshot')}</span>
        )}
      </div>
      {!streaming && (updatedAt > 0 || lastFrameAt !== null) && (
        <p className="text-muted-foreground">{t('tags.lastKnown')}</p>
      )}
      {snapshotFailed && <p className="text-status-warning">{t('tags.snapshotFailed')}</p>}
      {partial && <p className="text-status-warning">{t('tags.snapshotPartial')}</p>}
    </div>
  )
}
