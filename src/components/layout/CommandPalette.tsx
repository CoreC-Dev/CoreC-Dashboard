import { Cpu, Search, Send } from 'lucide-react'
import type React from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useDrivers, useTransports } from '@/api/hooks'
import { buildAdminGroups, buildMonitorItems } from '@/components/layout/navItems'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import { instancePaths } from '@/lib/instancePaths'
import { useUiStore } from '@/stores/uiStore'

function composingKey(e: KeyboardEvent) {
  return e.isComposing || e.keyCode === 229
}

interface PaletteEntry {
  key: string
  label: string
  hint?: string
  group: string
  icon: React.ComponentType<{ className?: string }>
  run: () => void
}

/**
 * The data-dependent half of the palette. It is mounted only while the
 * dialog is open, so a closed palette never calls data hooks — important for
 * shells rendered outside a QueryClientProvider (tests, embeds).
 */
const PaletteBody: React.FC<{
  onClose: () => void
  composing: React.RefObject<boolean>
}> = ({ onClose, composing }) => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id: instanceId } = useParams<{ id: string }>()
  const { data: driversData } = useDrivers()
  const { data: transportsData } = useTransports()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()

  const entries = useMemo<PaletteEntry[]>(() => {
    const paths = instancePaths(instanceId)
    if (!paths) return []
    const pages = [...buildMonitorItems(paths), ...buildAdminGroups(paths).flatMap((g) => g.items)]
    const list: PaletteEntry[] = pages.map((item) => ({
      key: item.path,
      label: t(item.labelKey),
      group: t('command.pages'),
      icon: item.icon,
      run: () => {
        navigate(item.path)
        onClose()
      },
    }))
    for (const driver of driversData?.drivers ?? []) {
      list.push({
        key: `driver:${driver.name}`,
        label: driver.name,
        hint: driver.type,
        group: t('command.drivers'),
        icon: Cpu,
        run: () => {
          navigate(paths.driver(driver.name))
          onClose()
        },
      })
    }
    for (const transport of transportsData?.transports ?? []) {
      list.push({
        key: `transport:${transport.name}`,
        label: transport.name,
        hint: transport.type,
        group: t('command.transports'),
        icon: Send,
        run: () => {
          navigate(paths.transport(transport.name))
          onClose()
        },
      })
    }
    return list
  }, [driversData, instanceId, navigate, onClose, t, transportsData])

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = q
      ? entries.filter(
          (e) =>
            e.label.toLowerCase().includes(q) ||
            e.hint?.toLowerCase().includes(q) ||
            e.group.toLowerCase().includes(q),
        )
      : entries
    return filtered.slice(0, 12)
  }, [entries, query])

  const selected = Math.min(active, results.length - 1)
  const selectedId = selected < 0 ? undefined : `${listId}-${selected}`
  useEffect(() => {
    if (selectedId) document.getElementById(selectedId)?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedId])

  const runAt = (index: number) => {
    const entry = results[index]
    if (entry) entry.run()
  }

  return (
    <>
      <div className="flex items-center gap-2 border-b border-border px-4 pr-10">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={selectedId}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={() => {
            composing.current = false
          }}
          onBlur={() => {
            composing.current = false
          }}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (composing.current || composingKey(e.nativeEvent) || !results.length) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((selected + 1) % results.length)
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((selected - 1 + results.length) % results.length)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (!e.repeat) runAt(selected)
            }
          }}
          placeholder={t('command.placeholder')}
          aria-label={t('command.placeholder')}
          className="h-10 min-w-0 flex-1 bg-transparent text-sm placeholder:text-muted-foreground"
        />
        <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          esc
        </kbd>
      </div>

      <div
        id={listId}
        role="listbox"
        aria-label={t('command.title')}
        className="max-h-[22rem] min-h-0 overflow-y-auto p-2"
      >
        {results.map((entry, index) => {
          const Icon = entry.icon
          return (
            <button
              id={`${listId}-${index}`}
              key={entry.key}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === selected}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => setActive(index)}
              onClick={() => runAt(index)}
              className={cn(
                'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                index === selected
                  ? 'bg-muted text-foreground font-semibold ring-2 ring-inset ring-ring'
                  : 'text-foreground',
              )}
            >
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{entry.label}</span>
              {entry.hint && (
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {entry.hint}
                </span>
              )}
              <span className="shrink-0 text-xs text-muted-foreground">{entry.group}</span>
            </button>
          )
        })}
      </div>
      {!results.length && (
        <div role="status" className="px-3 py-4 text-center text-sm text-muted-foreground">
          {t('command.empty')}
        </div>
      )}
      <DialogDescription className="border-t border-border px-4 py-2 text-xs">
        {t('command.hint')} · Ctrl/⌘K
      </DialogDescription>
    </>
  )
}

/**
 * ⌘K / Ctrl-K command palette — jumps to any monitor/admin page, or to a
 * driver/transport detail page, without hunting through the sidebar or a
 * list page. Mounted inside the instance route tree so its data hooks share
 * the instance QueryClient.
 */
export const CommandPalette: React.FC = () => {
  const { t } = useTranslation()
  const open = useUiStore((s) => s.commandOpen)
  const setOpen = useUiStore((s) => s.setCommandOpen)
  const composing = useRef(false)
  const trigger = useRef<HTMLElement | null>(null)
  const { pathname } = useLocation()
  const openedAt = useRef(pathname)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || composing.current || composingKey(e)) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        const showing = useUiStore.getState().commandOpen
        if (
          !showing &&
          document.querySelector('[role="alertdialog"], [role="dialog"], dialog[open]')
        )
          return
        e.preventDefault()
        setOpen(!showing)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      setOpen(false)
    }
  }, [setOpen])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="max-w-xl flex flex-col gap-0 p-0 sm:p-0"
        onOpenAutoFocus={() => {
          openedAt.current = pathname
          trigger.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null
        }}
        onCloseAutoFocus={(event) => {
          composing.current = false
          event.preventDefault()
          if (openedAt.current === pathname) trigger.current?.focus()
        }}
        onEscapeKeyDown={(e) => {
          if (composing.current || composingKey(e)) e.preventDefault()
        }}
      >
        <DialogHeader className="pl-4 pr-12 pt-3 text-left">
          <DialogTitle className="text-sm">{t('command.title')}</DialogTitle>
        </DialogHeader>
        {open && <PaletteBody composing={composing} onClose={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  )
}
