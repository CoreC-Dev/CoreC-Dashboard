import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import '@xterm/xterm/css/xterm.css'
import { Pause, Play, Terminal as TerminalIcon, Trash2 } from 'lucide-react'
import { CoreCWebSocket, type WSStatus } from '@/api/hooks'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { type LogEventFrame, logEventSchema } from '@/types/api'

const MAX_PENDING = 200
const STREAM_STATUS = {
  connecting: 'diagnostics.streamConnecting',
  open: 'diagnostics.streamConnected',
  error: 'diagnostics.streamError',
  closed: 'diagnostics.streamClosed',
  rejected: 'diagnostics.streamRejected',
} as const

// Only the terminal's own formatting may move the cursor or change its state.
function plainText(text: string) {
  const limit = 4096
  const line = text.slice(0, limit).replace(/\p{Cc}/gu, ' ')
  return text.length > limit ? `${line}…` : line
}

function logLine({ timestamp, level, type, payload }: LogEventFrame) {
  const time = timestamp ? new Date(timestamp).toLocaleTimeString() : ''
  const tag =
    level >= 8
      ? '\x1b[31m[ERROR]'
      : level >= 4
        ? '\x1b[33m[WARN]'
        : level < 0
          ? '\x1b[90m[DEBUG]'
          : '\x1b[36m[INFO]'
  return `\x1b[90m${time}\x1b[0m ${tag}\x1b[0m \x1b[1m${plainText(type)}\x1b[0m: ${plainText(payload)}`
}

/** Pausing freezes the viewport, not the /logs subscription. */
export const EventLogTerminal: React.FC<{ height?: string }> = ({ height = 'h-80' }) => {
  const { t } = useTranslation()
  const terminalRef = useRef<HTMLDivElement>(null)
  const controls = useRef<{ toggle: () => void; clear: () => void } | null>(null)
  const [status, setStatus] = useState<WSStatus>('connecting')
  const [gap, setGap] = useState(false)
  const [view, setView] = useState({ paused: false, unread: 0, lost: 0, limited: 0, invalid: 0 })

  useEffect(() => {
    if (!terminalRef.current) return
    const term = new Terminal({
      disableStdin: true,
      scrollback: 1000,
      fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
      fontSize: 12,
      theme: {
        background: '#0c0d12',
        foreground: '#e2e8f0',
        cursor: '#38bdf8',
        black: '#1e293b',
        red: '#f87171',
        green: '#4ade80',
        yellow: '#facc15',
        blue: '#60a5fa',
        magenta: '#c084fc',
        cyan: '#38bdf8',
        white: '#f8fafc',
      },
      convertEol: true,
    })
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(terminalRef.current)
    fitAddon.fit()

    const pending: string[] = []
    let paused = false
    let lost = 0
    let limited = 0
    let invalid = 0
    let connected = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const cancel = () => {
      if (timer !== null) clearTimeout(timer)
      timer = null
    }
    const flush = () => {
      cancel()
      if (!paused) {
        for (const line of pending) term.writeln(line)
        pending.length = 0
      }
      const next = { paused, unread: pending.length, lost, limited, invalid }
      setView((prev) =>
        prev.paused === next.paused &&
        prev.unread === next.unread &&
        prev.lost === next.lost &&
        prev.limited === next.limited &&
        prev.invalid === next.invalid
          ? prev
          : next,
      )
    }
    const schedule = () => {
      timer ??= setTimeout(flush, paused ? 100 : 16)
    }
    controls.current = {
      toggle() {
        paused = !paused
        flush()
        if (!paused) term.scrollToBottom()
      },
      clear() {
        pending.length = 0
        lost = limited = invalid = 0
        setGap(false)
        flush()
        term.clear()
        // xterm parses writes asynchronously. Erase any earlier writes still in its input queue.
        term.write('\x1b[2J\x1b[3J\x1b[H')
      },
    }

    const ws = new CoreCWebSocket(
      '/logs',
      {},
      (frame: unknown) => {
        const parsed = logEventSchema.safeParse(frame)
        if (parsed.success) {
          if (pending.length >= MAX_PENDING) {
            pending.shift()
            lost++
          }
          pending.push(logLine(parsed.data))
        } else {
          invalid++
        }
        schedule()
      },
      (next) => {
        if (connected && next !== 'open') setGap(true)
        connected = next === 'open'
        setStatus(next)
      },
      (count) => {
        limited += count
        schedule()
      },
      'immediate',
    )
    const handleResize = () => fitAddon.fit()
    window.addEventListener('resize', handleResize)
    return () => {
      controls.current = null
      cancel()
      ws.destroy()
      window.removeEventListener('resize', handleResize)
      term.dispose()
    }
  }, [])

  return (
    <Card className="border-border bg-card overflow-hidden">
      <CardHeader className="p-3 bg-muted/40 border-b border-border flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <TerminalIcon className="w-4 h-4 text-primary" aria-hidden />
          <CardTitle className="text-xs font-semibold">{t('diagnostics.terminalTitle')}</CardTitle>
          <span className="text-xs text-muted-foreground" role="status">
            {t(STREAM_STATUS[status])}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {view.paused && (
            <span className="text-xs font-mono">
              {t('diagnostics.logUnread', { count: view.unread, limit: MAX_PENDING })}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => controls.current?.toggle()}
            className="h-8 px-2 text-xs"
          >
            {view.paused ? (
              <>
                <Play className="w-3 h-3 mr-1 text-status-running" aria-hidden />
                <span>{t('diagnostics.resume')}</span>
              </>
            ) : (
              <>
                <Pause className="w-3 h-3 mr-1 text-status-warning" aria-hidden />
                <span>{t('diagnostics.pause')}</span>
              </>
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => controls.current?.clear()}
            className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            <Trash2 className="w-3 h-3 mr-1" aria-hidden />
            <span>
              {t(view.paused && view.unread > 0 ? 'diagnostics.clearUnread' : 'diagnostics.clear')}
            </span>
          </Button>
        </div>
      </CardHeader>
      {(gap || view.lost > 0 || view.limited > 0 || view.invalid > 0) && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 p-2 text-xs text-status-warning">
          {gap && <span>{t('diagnostics.logGap')}</span>}
          {view.lost > 0 && <span>{t('diagnostics.logLinesDropped', { count: view.lost })}</span>}
          {view.limited > 0 && (
            <span>{t('diagnostics.logRateLimited', { count: view.limited })}</span>
          )}
          {view.invalid > 0 && <span>{t('diagnostics.logInvalid', { count: view.invalid })}</span>}
        </div>
      )}
      <div ref={terminalRef} className={`${height} w-full p-2 bg-[#0c0d12]`} />
    </Card>
  )
}
