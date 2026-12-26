import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { isUnauthorized } from '@/api/connectionProbe'
import { getPointCount, getRuleSummary } from '@/api/endpoints/homeTopology'
import { Button } from '@/components/ui/button'
import { deriveTopologyView } from '@/features/home/instanceTopology'
import { ConnStateLabel } from '@/lib/constants'
import { instancePaths } from '@/lib/instancePaths'
import { useInstanceStore } from '@/stores/instanceStore'
import type { CoreCInstance } from '@/types/models'

type Details = {
  points?: Awaited<ReturnType<typeof getPointCount>>
  rules?: Awaited<ReturnType<typeof getRuleSummary>>
  time: string
}

/** Snapshots are transient and loaded once per expansion, never on a timer. */
export function InstanceCardTopology({ instance }: { instance: CoreCInstance }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2 text-sm font-medium">
        {t('instanceCard.topology')}
      </summary>
      {open && <TopologySnapshot instance={instance} />}
    </details>
  )
}

function TopologySnapshot({ instance }: { instance: CoreCInstance }) {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<Details>()
  const [refresh, setRefresh] = useState(0)
  const { id, secret, baseUrl, useProxy } = instance
  const { allInputs, allOutputs } = deriveTopologyView(instance.lastKnownInfo?.stats)

  // biome-ignore lint/correctness/useExhaustiveDependencies: explicit snapshot refresh
  useEffect(() => {
    const target = { baseUrl, secret, useProxy }
    const ctrl = new AbortController()
    const timeout = setTimeout(() => ctrl.abort(), 8000)
    let current = true
    const failed = (error: unknown) => {
      if (current && isUnauthorized(error)) {
        const saved = useInstanceStore.getState().getInstance(id)
        if (saved?.baseUrl === baseUrl && saved.secret === secret && saved.useProxy === useProxy) {
          useInstanceStore.getState().setProbeResult(id, false, undefined, 'unauthorized')
          ctrl.abort()
        }
      }
      return undefined
    }
    Promise.all([
      getPointCount(target, ctrl.signal).catch(failed),
      getRuleSummary(target, ctrl.signal).catch(failed),
    ]).then(([points, rules]) => {
      clearTimeout(timeout)
      if (current) setSnapshot({ points, rules, time: new Date().toLocaleTimeString() })
    })
    return () => {
      current = false
      clearTimeout(timeout)
      ctrl.abort()
    }
  }, [id, secret, baseUrl, useProxy, refresh])

  if (!snapshot) return <p role="status">{t('common.loading')}</p>
  const paths = instancePaths(id)
  const { points, rules, time } = snapshot
  const rows = [
    ...allInputs,
    ...allOutputs.filter(
      (item) => !allInputs.some((input) => !input.isDriver && item.name === input.name),
    ),
  ]
  return (
    <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
      <p role="status">
        {points
          ? t(points.complete ? 'instanceCard.points' : 'instanceCard.partialPoints', {
              count: points.count,
            })
          : t('instanceCard.pointsUnknown')}
      </p>
      <ul className="space-y-1">
        {rows.map((item) => (
          <li key={`${item.isDriver}-${item.name}`} className="rounded-lg bg-muted/40 p-2">
            <strong>{item.name}</strong> · {item.type} ·{' '}
            {t(ConnStateLabel[item.state]?.key ?? 'common.unknown')}
          </li>
        ))}
        {rules?.map((rule) => (
          <li key={`rule-${rule.name}`} className="rounded-lg bg-muted/40 p-2">
            <strong>{rule.name}</strong> · {rule.action} ·{' '}
            {rule.disabled ? t('common.disabled') : `${t('common.hits')}: ${rule.hit_count}`}
          </li>
        ))}
      </ul>
      {!rules && <p>{t('instanceCard.rulesUnknown')}</p>}
      {paths && (
        <Link className="inline-block py-1 underline underline-offset-4" to={paths.topology}>
          {t('topology.title')}
        </Link>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{time}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setSnapshot(undefined)
            setRefresh((v) => v + 1)
          }}
        >
          {t('common.refresh')}
        </Button>
      </div>
    </div>
  )
}
