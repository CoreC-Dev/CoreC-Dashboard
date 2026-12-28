// @vitest-environment jsdom
// log-format and stale-threshold are hot-patchable via PATCH /configs
// (CoreC supportedPatchKeys), so their rows must not carry the restart
// badge; genuinely restart-only fields keep it.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { BufferSection, LoggingSection } from '@/components/admin/GlobalConfigParts'
import { ApiSection, EngineSection } from '@/components/admin/GlobalConfigSections'
import i18n from '@/i18n'
import type { GlobalConfig } from '@/types/config'

const t = (key: string) => i18n.t(key)

/** The FieldRow element that contains the given label text. */
function rowOf(label: string): HTMLElement {
  const el = screen.getByText(label)
  const row = el.closest('.space-y-1')
  expect(row).toBeTruthy()
  return row as HTMLElement
}

function badgeCountIn(row: HTMLElement): number {
  return Array.from(row.querySelectorAll('*')).filter(
    (n) => n.textContent === t('globalConfig.restartRequired'),
  ).length
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

afterEach(() => {
  cleanup()
})

it('edits the startup policy only with a buffer and preserves the storage path on disable', () => {
  const update = vi.fn()
  const { rerender } = render(<BufferSection buffer={{}} update={update} />)
  const strict = screen.getByRole('switch', { name: t('globalConfig.bufferRequired') })
  expect(strict).toBeDisabled()
  expect(strict).toHaveAccessibleDescription(t('globalConfig.bufferRequiredHelp'))
  expect(badgeCountIn(rowOf(t('globalConfig.bufferRequired')))).toBeGreaterThan(0)
  const buffer = { enabled: true, path: '/cache' }
  rerender(<BufferSection buffer={buffer} update={update} />)
  fireEvent.click(strict)
  expect(update).toHaveBeenCalledWith('buffer.required', true)
  rerender(<BufferSection buffer={{ ...buffer, required: true }} update={update} />)
  fireEvent.click(screen.getByRole('switch', { name: t('globalConfig.bufferEnabled') }))
  expect(update).toHaveBeenCalledWith('buffer', { enabled: false, required: false, path: '/cache' })
})

it('associates labels and help with the real controls across repeated sections', () => {
  const update = vi.fn()
  const { container } = render(
    <>
      <LoggingSection global={{}} update={update} />
      <EngineSection engine={{}} update={update} />
      <ApiSection api={{}} update={update} />
      <ApiSection api={{}} update={update} />
    </>,
  )
  for (const key of ['logLevel', 'logFormat', 'engineOnBadQuality']) {
    expect(
      screen.getByRole('combobox', { name: t(`globalConfig.${key}`) }),
    ).toHaveAccessibleDescription(t(`globalConfig.${key}Help`))
  }
  for (const key of ['writeAuditPath', 'deadLetterPath', 'apiSecret']) {
    for (const field of screen.getAllByLabelText(t(`globalConfig.${key}`))) {
      expect(field.tagName).toBe('INPUT')
      expect(field).toHaveAccessibleDescription(t(`globalConfig.${key}Help`))
    }
  }
  const ids = [...container.querySelectorAll('[id]')].map((node) => node.id)
  expect(new Set(ids).size).toBe(ids.length)
})

it('keeps fast collection tuning optional, budgeted and marked for restart', () => {
  const update = vi.fn()
  const { rerender } = render(<EngineSection engine={{ 'data-bus-size': 17 }} update={update} />)
  fireEvent.click(screen.getByText(t('globalConfig.collectionBursts')))
  const spread = screen.getByRole('checkbox', { name: t('globalConfig.spreadReads') })
  const transfer = screen.getByRole('spinbutton', { name: t('globalConfig.priorityReserve') })
  expect(spread).not.toBeChecked()
  expect(transfer).toHaveAttribute('max', '8')
  expect(badgeCountIn(rowOf(t('globalConfig.priorityReserve')))).toBeGreaterThan(0)
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(spread)
  expect(update).toHaveBeenCalledWith('engine.spread-reads', true)
  fireEvent.change(transfer, { target: { value: '8' } })
  expect(update).toHaveBeenCalledWith('engine.priority-reserve', 8)
  rerender(
    <EngineSection engine={{ 'data-bus-size': 15, 'priority-reserve': 8 }} update={update} />,
  )
  expect(transfer).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByRole('alert')).toHaveTextContent('7')
  fireEvent.change(transfer, { target: { value: '' } })
  expect(update).toHaveBeenCalledWith('engine.priority-reserve', undefined)
})

describe('restart badges on hot-patchable global fields', () => {
  it('log-format row carries no restart badge', () => {
    render(<LoggingSection global={{}} update={() => {}} />)

    const row = rowOf(t('globalConfig.logFormat'))
    expect(badgeCountIn(row)).toBe(0)
  })

  it('stale-threshold row carries no restart badge', () => {
    render(<EngineSection engine={{}} update={() => {}} />)

    const row = rowOf(t('globalConfig.engineStaleThreshold'))
    expect(badgeCountIn(row)).toBe(0)
  })

  it('restart-only fields keep the badge (api.listen, engine.workers)', () => {
    render(<ApiSection api={{} as NonNullable<GlobalConfig['api']>} update={() => {}} />)
    expect(badgeCountIn(rowOf(t('globalConfig.apiListen')))).toBeGreaterThan(0)
    cleanup()

    render(<EngineSection engine={{}} update={() => {}} />)
    expect(badgeCountIn(rowOf(t('globalConfig.engineWorkers')))).toBeGreaterThan(0)
  })
})
