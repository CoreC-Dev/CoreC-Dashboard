import { memo } from 'react'
import { ConnStateLabel } from '@/lib/constants'
import { formatNumber } from '@/lib/utils'
import type { DriverStatus } from '@/types/models'

type DriverCardProps = Pick<DriverStatus, 'name' | 'type' | 'state' | 'read_count' | 'error_count'>

const DriverCard = memo(function DriverCard({
  name,
  type,
  state,
  read_count,
  error_count,
}: DriverCardProps) {
  const status = ConnStateLabel[state] || ConnStateLabel[0]
  return (
    <div className="min-w-0 rounded-2xl border border-border/70 bg-background/60 p-3 transition-colors hover:border-primary/30 hover:bg-muted/40">
      <div className="flex items-center gap-2">
        <span className={`h-2 w-2 shrink-0 rounded-full ${status.dotColor}`} />
        <span className="truncate text-sm font-semibold">{name}</span>
      </div>
      <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{type}</div>
      <div className="mt-2.5 flex items-center justify-between text-[11px] tnum">
        <span className="text-muted-foreground">
          R:
          <span className="ml-1 font-medium text-foreground/80">{formatNumber(read_count)}</span>
        </span>
        <span className={error_count > 0 ? 'text-status-error' : 'text-muted-foreground/70'}>
          E:{error_count}
        </span>
      </div>
    </div>
  )
})

export const DashboardDrivers = memo(function DashboardDrivers({
  drivers,
}: {
  drivers: readonly DriverStatus[]
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
      {drivers.map((driver) => (
        <DriverCard
          key={driver.name}
          name={driver.name}
          type={driver.type}
          state={driver.state}
          read_count={driver.read_count}
          error_count={driver.error_count}
        />
      ))}
    </div>
  )
})
