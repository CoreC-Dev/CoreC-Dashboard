// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventLogTerminal } from '@/components/admin/EventLogTerminal'
import i18n from '@/i18n'
import type { WSStatus } from '@/types/models'

const terminal = {
  clear: vi.fn(),
  dispose: vi.fn(),
  writeln: vi.fn(),
  scrollToBottom: vi.fn(),
}
const socket = {
  message: (_frame: unknown) => {},
  status: (_status: WSStatus) => {},
  drop: (_count: number) => {},
  destroy: vi.fn(),
}

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    open = vi.fn()
    loadAddon = vi.fn()
    clear = terminal.clear
    write = vi.fn()
    dispose = terminal.dispose
    writeln = terminal.writeln
    scrollToBottom = terminal.scrollToBottom
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn()
  },
}))
vi.mock('@/api/hooks', () => ({
  CoreCWebSocket: class {
    destroy = socket.destroy
    constructor(
      path: string,
      _params: object,
      message: typeof socket.message,
      status: typeof socket.status,
      drop: typeof socket.drop,
      mode: string,
    ) {
      expect(path).toBe('/logs')
      expect(mode).toBe('immediate')
      Object.assign(socket, { message, status, drop })
    }
  },
}))

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function send(payload: string) {
  socket.message({ timestamp: '', type: 'bus', level: 'WARN', payload })
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const flush = () => act(() => vi.advanceTimersByTime(120))
const payloads = () => terminal.writeln.mock.calls.map(([line]) => String(line).split(': ').at(-1))

describe('EventLogTerminal', () => {
  it('freezes even a pending flush, keeps receiving, and resumes in order exactly once', () => {
    render(<EventLogTerminal />)
    send('before')
    flush()
    send('in flight')
    click('Pause scrolling')
    send('during')
    flush()
    expect(screen.getByText(/Unread: 2 \/ 200/)).toBeTruthy()
    expect(payloads()).toEqual(['before'])
    expect(socket.destroy).not.toHaveBeenCalled()
    click('Resume scrolling')
    expect(terminal.scrollToBottom).toHaveBeenCalledOnce()
    expect(screen.queryByText(/Unread:/)).toBeNull()
    send('live')
    flush()
    expect(payloads()).toEqual(['before', 'in flight', 'during', 'live'])
  })

  it('retains the newest bounded backlog and keeps losses separate across resume and reconnect', () => {
    render(<EventLogTerminal />)
    act(() => socket.status('open'))
    click('Pause scrolling')
    for (let i = 0; i < 207; i++) send(`log-${i}`)
    socket.drop(12)
    socket.message({ level: 'bogus' })
    act(() => socket.status('closed'))
    flush()
    expect(terminal.writeln).not.toHaveBeenCalled()
    expect(screen.getByText(/Unread: 200 \/ 200/)).toBeTruthy()
    expect(screen.getByText('Connection closed')).toBeTruthy()
    act(() => socket.status('open'))
    click('Resume scrolling')
    expect(payloads()).toEqual(Array.from({ length: 200 }, (_, i) => `log-${i + 7}`))
    expect(screen.getByText(/older events lost: 7/)).toBeTruthy()
    expect(screen.getByText(/Rate-limit drops reported: 12/)).toBeTruthy()
    expect(screen.getByText('Invalid frames skipped: 1')).toBeTruthy()
    expect(screen.getByText(/missed while offline cannot be counted/)).toBeTruthy()
    click('Clear log')
    expect(
      screen.queryByText(/older events lost|drops reported|frames skipped|while offline/),
    ).toBeNull()
  })

  it('clears pending and unread events without replay and cancels the next flush on unmount', () => {
    const { unmount } = render(<EventLogTerminal />)
    send('pending')
    click('Clear log')
    click('Pause scrolling')
    send('paused')
    flush()
    click('Clear log and unread events')
    expect(terminal.clear).toHaveBeenCalledTimes(2)
    expect(screen.getByText(/Unread: 0 \/ 200/)).toBeTruthy()
    click('Resume scrolling')
    send('after')
    unmount()
    flush()
    expect(terminal.writeln).not.toHaveBeenCalled()
    expect(terminal.dispose).toHaveBeenCalledOnce()
    expect(socket.destroy).toHaveBeenCalledOnce()
  })

  it('bounds live bursts too and does not run log payloads as terminal escape codes', () => {
    render(<EventLogTerminal />)
    for (let i = 0; i < 200; i++) send(String(i))
    send('\x1b[2J\nlast')
    flush()
    expect(screen.getByText(/older events lost: 1/)).toBeTruthy()
    expect(payloads()).toHaveLength(200)
    expect(payloads()[0]).toBe('1')
    expect(payloads().at(-1)).toBe(' [2J last')
    send('x'.repeat(10000))
    flush()
    expect(payloads().at(-1)).toBe(`${'x'.repeat(4096)}…`)
  })
})
