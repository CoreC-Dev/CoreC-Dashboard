// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { TagTable } from '@/components/monitor/TagTable'
import i18n from '@/i18n'
import { tagKey } from '@/lib/tagExplorer'
import { emptyTagInventory, updateTags } from '@/lib/tagInventory'
import type { DataPoint } from '@/types/models'

const noop = () => {}
const points: DataPoint[] = ['pump-east', 'pump-west'].map((device, i) => ({
  driver: 'plc1',
  device,
  tag: 'temperature',
  type: 'int16',
  value: i ? 222 : 111,
  quality: i,
  timestamp: '2026-01-01T00:00:00Z',
}))

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

function renderTable({
  filteredTags = [],
  ...over
}: Partial<Parameters<typeof TagTable>[0]> & { filteredTags?: DataPoint[] } = {}) {
  const tags = updateTags(
    emptyTagInventory(),
    new Map(filteredTags.map((point) => [tagKey(point), { point, flashTick: 0 }])),
  )
  return render(
    <TagTable
      tags={tags}
      order={filteredTags.map((_, i) => i)}
      expandedKey={null}
      details={null}
      onToggleDetails={noop}
      sortKey={null}
      sortDir="asc"
      onToggleSort={noop}
      showLoading={false}
      showError={false}
      error={null}
      isFetching={false}
      onRetry={noop}
      hasActiveFilters={false}
      onClearFilters={noop}
      {...over}
    />,
  )
}

describe('TagTable', () => {
  it('uses container-sized rows with sortable headers and full readings instead of fixed percentage cells', () => {
    const onToggleSort = vi.fn()
    const { container } = renderTable({ filteredTags: points, sortKey: 'tag', onToggleSort })
    expect(screen.getByRole('table', { name: 'Tags' })).toHaveClass('min-w-0')
    expect(screen.getByRole('columnheader', { name: 'Tag Name' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    )
    expect(container.querySelectorAll('th[aria-sort]')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Timestamp' }))
    expect(onToggleSort).toHaveBeenCalledWith('timestamp')
    for (const label of ['pump-east', 'pump-west', '111', '222', 'Good', 'Bad'])
      expect(screen.getByText(label)).toBeTruthy()
    for (const row of container.querySelectorAll('tbody tr')) {
      expect(row).toHaveClass('flex-wrap', '@min-[48rem]:grid')
      expect(row.querySelector('.truncate, [style*="width"]')).toBeNull()
    }
  })

  it('renders only the selected device disclosure, even after sorting', () => {
    const onToggleDetails = vi.fn()
    renderTable({
      filteredTags: [...points].reverse(),
      onToggleDetails,
      expandedKey: tagKey(points[1]),
      details: <span>Expanded west</span>,
    })
    expect(screen.getByRole('button', { name: /Details.*pump-west/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(screen.getAllByText('Expanded west')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /Details.*pump-east/ }))
    expect(onToggleDetails).toHaveBeenCalledExactlyOnceWith(tagKey(points[0]))
  })

  it('an unfiltered zero-tag instance shows setup guidance, not a filter complaint', () => {
    renderTable()
    expect(
      screen.getByText('No tags yet. Check that a driver is connected and tags are configured.'),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it('a filter that matched nothing offers the one-click clear', () => {
    const onClearFilters = vi.fn()
    renderTable({ hasActiveFilters: true, onClearFilters })
    expect(screen.getByText('No tags match your filters')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(onClearFilters).toHaveBeenCalledTimes(1)
  })
})
