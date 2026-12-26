import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router-dom'
import { getTagSnapshot } from '@/api/endpoints'
import { TagQuality, TagTimestamp, TagValue } from '@/components/monitor/TagReading'
import { Button } from '@/components/ui/button'
import { instancePaths } from '@/lib/instancePaths'
import { tagKey } from '@/lib/tagExplorer'
import { useConnectionStore } from '@/stores/connectionStore'
import type { TagSnapshot } from '@/types/tagSnapshot'

const MAX_TAGS = 200

export function DriverTagValues({ driver }: { driver: string }) {
  const { t } = useTranslation()
  const { id } = useParams<{ id: string }>()
  const paths = instancePaths(id)
  const client = useQueryClient()
  const connected = useConnectionStore((state) => state.isConnected)
  const key = ['tags', 'snapshot', id, driver]
  const { data, isPending, isError, dataUpdatedAt, refetch, isFetching } = useQuery({
    queryKey: key,
    enabled: !!driver && connected,
    refetchInterval: 5000,
    queryFn: async () => {
      const next = await getTagSnapshot(driver)
      const prev = client.getQueryData<TagSnapshot>(key)
      if (next.complete || !prev) return next
      const points = new Map(prev.points.map((point) => [tagKey(point), point]))
      for (const point of next.points) points.set(tagKey(point), point)
      return { ...next, points: [...points.values()] }
    },
  })
  const tags = data?.points ?? []
  return (
    <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
      {id && (
        <p>
          {t('tags.instance')}: {id} · {t('common.driver')}:{' '}
          <bdi className="whitespace-pre-wrap">{driver}</bdi>
        </p>
      )}
      {dataUpdatedAt > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('tags.snapshotTime', { time: new Date(dataUpdatedAt).toLocaleString() })}
        </p>
      )}
      {(isError || !connected) && (
        <div className="flex flex-wrap items-center gap-2 text-status-warning">
          {t('tags.snapshotFailed')}
          <Button
            variant="outline"
            size="sm"
            onClick={() => refetch()}
            disabled={isFetching || !connected}
          >
            {t('common.retry')}
          </Button>
        </div>
      )}
      {data?.complete === false && (
        <p className="text-status-warning">{t('tags.snapshotPartial')}</p>
      )}
      {isPending && connected && <p>{t('drivers.loadingTagValues')}</p>}
      {data?.complete && !isError && !tags.length && <p>{t('drivers.noTagValues', { driver })}</p>}
      {tags.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {tags.slice(0, MAX_TAGS).map((point) => (
            <li
              key={tagKey(point)}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2"
            >
              <div className="min-w-0 grow basis-40">
                {paths ? (
                  <Link
                    className="block whitespace-pre-wrap font-mono font-semibold underline underline-offset-2"
                    to={`${paths.tagExplorer(point.driver, point.tag)}&device=${encodeURIComponent(point.device ?? '')}`}
                  >
                    {point.tag} · {t('common.device')}: {point.device || t('tags.noDevice')}
                  </Link>
                ) : (
                  <span>
                    {point.tag} · {point.device || t('tags.noDevice')}
                  </span>
                )}
                <p className="text-xs text-muted-foreground">
                  {point.type} · {t('common.group')}: {point.group || '—'}
                </p>
              </div>
              <TagValue point={point} />
              <TagQuality point={point} />
              <span className="text-xs">
                <TagTimestamp timestamp={point.timestamp} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {paths && (
        <Link
          className="block py-2 text-center font-medium underline underline-offset-2"
          to={paths.tagExplorer(driver)}
        >
          {tags.length > MAX_TAGS
            ? t('drivers.showingFirstTags', { count: tags.length })
            : t('nav.tags')}
        </Link>
      )}
    </div>
  )
}
