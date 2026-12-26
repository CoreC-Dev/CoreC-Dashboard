import { ArrowDown, ArrowUp, MoreVertical, Pencil, Play, RefreshCw, Trash2 } from 'lucide-react'
import { memo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { InstanceCardTopology } from '@/features/home/InstanceCardTopology'
import { ProbeSummary } from '@/features/home/ProbeSummary'
import { probeOneInstance } from '@/features/home/useHomepageProbe'
import { instancePaths } from '@/lib/instancePaths'
import { PROBE_ERROR_I18N_KEYS, useInstanceStore } from '@/stores/instanceStore'
import type { CoreCInstance } from '@/types/models'

export interface InstanceCardProps {
  instance: CoreCInstance
  onEdit: (instance: CoreCInstance) => void
  onMove?: (from: number, to: number, name: string) => void
}

export const InstanceCard = memo(function InstanceCard({
  instance,
  onEdit,
  onMove,
}: InstanceCardProps) {
  const { t } = useTranslation()
  const { id, lastConnectedAt, lastKnownInfo } = instance
  const probing = useInstanceStore((s) => s.probing[id] ?? false)
  const error = useInstanceStore((s) => s.probeErrors[id])
  const position = useInstanceStore((s) => s.instances.findIndex((i) => i.id === id))
  const total = useInstanceStore((s) => s.instances.length)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const actions = useRef<HTMLButtonElement>(null)
  const paths = instancePaths(id)
  const stats = lastKnownInfo?.stats
  const status = error
    ? 'error'
    : lastConnectedAt
      ? 'connected'
      : probing
        ? 'connecting'
        : 'unknown'
  const color = {
    connected: 'bg-status-running',
    error: 'bg-status-error',
    connecting: 'bg-status-warning',
    unknown: 'bg-status-idle',
  }[status]
  const label = t(`common.${status}`)

  function move(direction: -1 | 1) {
    const { instances, reorderInstances } = useInstanceStore.getState()
    const ids = instances.map((i) => i.id)
    const idx = ids.indexOf(id)
    const target = idx + direction
    if (idx === -1 || target < 0 || target >= ids.length) return
    ;[ids[idx], ids[target]] = [ids[target], ids[idx]]
    onMove?.(idx, target, instance.name)
    reorderInstances(ids)
  }

  return (
    <>
      <article
        className="min-w-0 rounded-3xl squircle border border-border bg-card p-4 space-y-2 [overflow-wrap:anywhere]"
        style={
          instance.color ? { borderTopColor: instance.color, borderTopWidth: '3px' } : undefined
        }
      >
        <div className="flex items-start justify-between gap-1">
          <h3 className="font-semibold text-sm">{instance.name}</h3>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 shrink-0"
                ref={actions}
                aria-label={t('common.moreActions')}
              >
                <MoreVertical size={16} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => move(-1)} disabled={position <= 0}>
                <ArrowUp size={16} />
                {t('instances.moveUp')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => move(1)}
                disabled={position < 0 || position >= total - 1}
              >
                <ArrowDown size={16} />
                {t('instances.moveDown')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => onEdit(instance)}>
                <Pencil size={16} />
                {t('common.edit')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setConfirmDelete(true)}
                className="text-status-error focus:text-status-error"
              >
                <Trash2 size={16} />
                {t('common.delete')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {paths && (
            <Button size="sm" className="h-9 flex-1" asChild>
              <Link to={paths.dashboard}>
                <Play size={14} />
                {t('instances.enter')}
              </Link>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t('common.edit')}
            title={t('common.edit')}
            onClick={() => onEdit(instance)}
          >
            <Pencil size={16} />
          </Button>
          {error && (
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={() => void probeOneInstance(id)}
              disabled={probing}
              aria-label={t('instances.retryConnection')}
              title={t('instances.retryConnection')}
            >
              <RefreshCw className={probing ? 'animate-spin' : ''} size={16} />
            </Button>
          )}
        </div>
        <div className="font-mono text-xs text-muted-foreground">{instance.baseUrl}</div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="relative size-2.5 shrink-0" role="img" title={label} aria-label={label}>
            {status === 'connecting' && (
              <span
                aria-hidden
                className="absolute inset-0 rounded-full bg-status-warning/40 radar-ping"
              />
            )}
            <span className={`block size-2.5 rounded-full transition-colors ${color}`} />
          </span>
          <span>{label}</span>
          {lastConnectedAt && error !== 'unauthorized' && (
            <time dateTime={lastConnectedAt} className="text-xs text-muted-foreground">
              {t('instanceCard.verified', { time: new Date(lastConnectedAt).toLocaleString() })}
            </time>
          )}
        </div>
        {error ? (
          <p className="text-sm">{t(PROBE_ERROR_I18N_KEYS[error])}</p>
        ) : !instance.secret ? (
          <p className="text-sm">{t('instances.missingKey')}</p>
        ) : instance.connectLater ? (
          <p className="text-sm">{t('instances.deferred')}</p>
        ) : (
          lastKnownInfo &&
          lastConnectedAt && (
            <>
              <ProbeSummary info={lastKnownInfo} diagnostics={paths?.diagnostics} />
              {stats && (
                <div className="space-y-1 rounded-lg bg-muted/50 p-2 text-sm">
                  <p>
                    {t('instanceCard.counts', {
                      drivers: stats.drivers,
                      transports: stats.transports,
                      rules: stats.rules ?? '—',
                    })}
                  </p>
                  <p className="tnum">
                    {t('instanceCard.throughput')}: {stats.points_per_sec?.toFixed(1) ?? '—'} pts/s
                    {stats.total_errors !== undefined &&
                      ` · ${t('instanceCard.errors', { count: stats.total_errors })}`}
                    {stats.total_dropped !== undefined &&
                      stats.total_dropped > 0 &&
                      ` · ${t('instanceCard.dropped')}: ${stats.total_dropped}`}
                  </p>
                </div>
              )}
              <InstanceCardTopology instance={instance} />
            </>
          )
        )}
        {instance.tags && (
          <div className="flex flex-wrap gap-1.5">
            {[...new Set(instance.tags)].map((tag) => (
              <span key={tag} className="text-xs px-2 py-0.5 rounded-full bg-muted">
                {tag}
              </span>
            ))}
          </div>
        )}
      </article>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            if (document.activeElement !== document.body || !actions.current) return
            event.preventDefault()
            actions.current.focus({ preventScroll: true })
          }}
          className="sm:max-w-[400px] max-h-[90dvh] overflow-auto [overflow-wrap:anywhere]"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('instances.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('instances.deleteConfirm', { name: instance.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className="h-auto whitespace-normal"
              onClick={() => {
                useInstanceStore.getState().deleteInstance(id)
                setConfirmDelete(false)
              }}
            >
              {t('instances.deleteConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
})
