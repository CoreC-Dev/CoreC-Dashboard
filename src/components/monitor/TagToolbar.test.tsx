// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { TagToolbar } from '@/components/monitor/TagToolbar'
import i18n from '@/i18n'

const noop = () => {}
function renderToolbar(over: Partial<Parameters<typeof TagToolbar>[0]> = {}) {
  return render(
    <TagToolbar
      searchTerm=""
      exactTag={false}
      onSearchChange={noop}
      selectedDriver=""
      onDriverChange={noop}
      selectedDevice={null}
      onDeviceChange={noop}
      devices={[]}
      selectedGroup=""
      onGroupChange={noop}
      selectedQuality="all"
      onQualityChange={noop}
      staleOnly={false}
      onStaleOnlyChange={noop}
      drivers={[]}
      uniqueGroups={[]}
      filteredCount={0}
      isFetching={false}
      onRefresh={noop}
      onClearFilters={noop}
      {...over}
    />,
  )
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

it('labels the quality selector and stale toggle and delivers selections', () => {
  const onStaleOnlyChange = vi.fn()
  const onQualityChange = vi.fn()
  renderToolbar({ onStaleOnlyChange, onQualityChange })
  fireEvent.change(screen.getByRole('combobox', { name: 'Quality' }), { target: { value: 'bad' } })
  expect(onQualityChange).toHaveBeenCalledWith('bad')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Stale Tags Only' }))
  expect(onStaleOnlyChange).toHaveBeenCalledWith(true)
})

it('keeps unknown selections visible in full and gives each clear button a distinct name', () => {
  const onDeviceChange = vi.fn()
  const device = 'line-'.repeat(32)
  renderToolbar({
    selectedDriver: 'all',
    selectedDevice: device,
    onDeviceChange,
    staleOnly: true,
    filteredCount: null,
  })
  expect(screen.getByRole('combobox', { name: 'Driver' })).toHaveDisplayValue('all')
  expect(screen.getByRole('combobox', { name: 'Device' })).toHaveDisplayValue(device)
  expect(screen.getByText(`Device: ${device}`)).not.toHaveClass('truncate')
  expect(screen.getByRole('button', { name: 'Remove filter: Driver: all' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: `Remove filter: Device: ${device}` }))
  expect(onDeviceChange).toHaveBeenCalledWith(null)
  expect(screen.getByText('Points: unknown')).toBeTruthy()
})
