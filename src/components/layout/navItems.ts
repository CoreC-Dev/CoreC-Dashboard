import {
  Bell,
  Cpu,
  FileCode2,
  Gauge,
  LayoutDashboard,
  Network,
  Send,
  Sliders,
  Tag,
  TerminalSquare,
} from 'lucide-react'
import type React from 'react'
import type { instancePaths } from '@/lib/instancePaths'

type InstancePaths = ReturnType<typeof instancePaths>

export type RailItem = {
  path: string
  labelKey: string
  icon: React.ComponentType<{ className?: string }>
  /**
   * Optional live badge marker: 'alerts' renders an unread-alert
   * count pill fed by the instance-level alert provider's store. Keeping
   * this a semantic key (not a value) lets navItems stay pure data — the
   * renderer (SidebarNav) resolves the data source.
   */
  badge?: 'alerts'
}

/** A labeled sub-group of rail items. */
export type NavGroup = {
  labelKey: string
  items: RailItem[]
}

export function buildMonitorItems(paths: InstancePaths): RailItem[] {
  if (!paths) return []
  return [
    { path: paths.dashboard, labelKey: 'nav.dashboard', icon: LayoutDashboard },
    { path: paths.tags, labelKey: 'nav.tags', icon: Tag },
    { path: paths.alerts, labelKey: 'nav.alerts', icon: Bell, badge: 'alerts' },
  ]
}

/**
 * Admin-section nav items as two labeled sub-groups: configuration
 * management (drivers/transports/rules/config) and operations & diagnostics
 * (write/topology/diagnostics), each with its own small section label —
 * the group copy lives in the packs so the renderer stays dumb.
 */
export function buildAdminGroups(paths: InstancePaths): NavGroup[] {
  if (!paths) return []
  return [
    {
      labelKey: 'nav.adminConfig',
      items: [
        { path: paths.drivers, labelKey: 'nav.drivers', icon: Cpu },
        { path: paths.transports, labelKey: 'nav.transports', icon: Send },
        { path: paths.rules, labelKey: 'nav.rules', icon: Sliders },
        { path: paths.config, labelKey: 'nav.config', icon: FileCode2 },
      ],
    },
    {
      labelKey: 'nav.adminOps',
      items: [
        { path: paths.write, labelKey: 'nav.write', icon: TerminalSquare },
        { path: paths.topology, labelKey: 'nav.topology', icon: Network },
        { path: paths.diagnostics, labelKey: 'nav.diagnostics', icon: Gauge },
      ],
    },
  ]
}
