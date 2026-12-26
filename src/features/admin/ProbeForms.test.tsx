// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { DriverWizard } from '@/features/admin/DriverWizard'
import { TransportWizard } from '@/features/admin/TransportWizard'
import { TransportEditConfigSection } from '@/features/admin/transportDetail/EditConfigSection'
import i18n from '@/i18n'
import { validateFullConfig } from '@/lib/configSchema'
import { dumpConfigYaml, parseConfigYaml } from '@/lib/configYaml'
import { useConfigStore } from '@/stores/configStore'
import type { DriverConfig } from '@/types/config'

const fixture = vi.hoisted(() => ({ yaml: '', apply: '' }))
vi.mock('@/api/hooks', async (original) => ({
  ...(await original<typeof import('@/api/hooks')>()),
  useConfigSnapshot: () => ({ data: { yaml: fixture.yaml } }),
}))
vi.mock('@/hooks/useConfigPut', () => ({
  useConfigPut: ({ afterYaml }: { afterYaml: string }) => {
    fixture.apply = afterYaml
    return { dialogProps: { open: false, applying: false }, setOpen: vi.fn() }
  },
}))
vi.mock('@/components/wizard/ConfigApplyConfirmationDialog', () => ({
  ConfigApplyConfirmationDialog: () => null,
}))

vi.setConfig({ testTimeout: 15_000 })
beforeAll(async () => {
  await i18n.changeLanguage('en')
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})
afterEach(() => {
  cleanup()
  fixture.yaml = ''
  fixture.apply = ''
  useConfigStore.getState().reset()
})
function mount(element: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>)
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}
function fill(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } })
}
const plc = { name: 'plc', type: 'modbus-tcp', settings: { host: 'localhost' } }
const file = './tags/line.yaml'

it('accepts an omitted or empty inline list only with a nonblank server file', () => {
  for (const tags of [undefined, []]) {
    const valid = (path?: string) =>
      validateFullConfig({ drivers: [{ ...plc, tags, 'tags-file': path }] }).valid
    expect(valid(file)).toBe(true)
    expect(valid('   ')).toBe(false)
    expect(valid()).toBe(false)
  }
})

it('creates a driver using only a server file and restores the path after switching modes', () => {
  useConfigStore.getState().seedFromServer('drivers: []')
  mount(<DriverWizard open onOpenChange={vi.fn()} />)
  fireEvent.click(screen.getByText('Modbus TCP'))
  click('Next')
  fill(screen.getAllByRole('textbox')[0]!, plc.name)
  fill(screen.getAllByRole('textbox')[1]!, plc.settings.host)
  click('Next')
  fireEvent.click(screen.getByLabelText('Server file'))
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  fill(screen.getByLabelText('Server tags file'), ` ${file} `)
  fireEvent.click(screen.getByLabelText('File and manual entry'))
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  fireEvent.click(screen.getByLabelText('Server file'))
  expect(screen.getByLabelText('Server tags file')).toHaveValue(` ${file} `)
  click('Next')
  expect(screen.queryByLabelText('Server tags file')).toBeNull()
  click('Next')
  click('Finish')
  expect(useConfigStore.getState().workingConfig?.drivers?.[0]).toMatchObject({
    ...plc,
    tags: [],
    'tags-file': file,
  })
})

it('edits merged sources without losing inline tags or retaining a deselected path', () => {
  const driver: DriverConfig = {
    ...plc,
    type: 'modbus-tcp',
    tags: [{ name: 'flow', type: 'uint16', address: '40001' }],
    'tags-file': file,
  }
  useConfigStore.getState().seedFromServer(dumpConfigYaml({ drivers: [driver] }))
  mount(<DriverWizard open onOpenChange={vi.fn()} existingDriver={driver} />)
  click('Next')
  click('Next')
  expect(screen.getByLabelText('File and manual entry')).toBeChecked()
  expect(screen.getByLabelText('Server tags file')).toHaveValue(file)
  fireEvent.click(screen.getByLabelText('Manual entry'))
  expect(screen.getByText(/Only the selected source/)).toBeTruthy()
  click('Next')
  click('Next')
  click('Finish')
  expect(useConfigStore.getState().workingConfig?.drivers?.[0]).toEqual({
    ...plc,
    tags: driver.tags,
  })
})

it('round-trips HTTP header objects from creation through the detail apply payload, including commas, colons and removal', () => {
  const value = 'application/json, text/plain; version=1:2'
  useConfigStore.getState().seedFromServer('transports: []')
  const wizard = mount(<TransportWizard open onOpenChange={vi.fn()} />)
  fireEvent.click(screen.getByText('HTTP / Webhook'))
  click('Next')
  fill(screen.getByPlaceholderText('cloud-mqtt'), 'out')
  fill(
    screen.getByPlaceholderText('http://localhost:8080/api/v1/telemetry'),
    'http://localhost:8080/out',
  )
  click('Add header')
  fill(screen.getByLabelText('Header name 1'), 'Accept')
  fill(screen.getByLabelText('Header value 1'), value)
  click('Add header')
  fill(screen.getByLabelText('Header name 2'), 'accept')
  expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  fill(screen.getByLabelText('Header name 2'), 'X-Data')
  fill(screen.getByLabelText('Header value 2'), 'first,second')
  click('Next')
  click('Next')
  click('Finish')
  const config = useConfigStore.getState().workingConfig
  expect(config?.transports?.[0]?.settings.headers).toEqual({
    Accept: value,
    'X-Data': 'first,second',
  })
  fixture.yaml = dumpConfigYaml(config ?? {})
  wizard.unmount()
  mount(
    <TransportEditConfigSection
      transport={{
        name: 'out',
        type: 'http',
        state: 2,
        published: 0,
        failed: 0,
        received: 0,
        last_publish: '',
        queue_size: 0,
        dropped_commands: 0,
      }}
    />,
  )
  click('Toggle edit configuration section')
  const headers = () => parseConfigYaml(fixture.apply).transports?.[0]?.settings.headers
  const preview = screen.getByRole('button', { name: 'Preview & hot-reload' })
  expect(screen.getByLabelText('Header value 1')).toHaveValue(value)
  expect(screen.getByLabelText('Header value 2')).toHaveValue('first,second')
  expect(preview).toBeDisabled()
  expect(fixture.apply).toBe('')
  fill(screen.getByLabelText('Header name 2'), 'Invalid Name')
  expect(preview).toBeDisabled()
  expect(fixture.apply).toBe('')
  fill(screen.getByLabelText('Header name 2'), 'X-Data')
  fill(screen.getByLabelText('Header value 2'), 'left: right, next')
  expect(fixture.apply).toBe('')
  fireEvent.click(preview)
  const updated = { Accept: value, 'X-Data': 'left: right, next' }
  expect(headers()).toEqual(updated)
  click('Add header')
  fill(screen.getByLabelText('Header name 3'), 'X-Other')
  fill(screen.getByLabelText('Header value 3'), 'extra')
  fireEvent.click(preview)
  expect(headers()).toEqual({ ...updated, 'X-Other': 'extra' })
  click('Remove header 3')
  fireEvent.click(preview)
  expect(headers()).toEqual(updated)

  // Renaming or removing a persisted key cannot be patched in place.
  fill(screen.getByLabelText('Header name 2'), 'X-Other')
  fireEvent.click(preview)
  expect(fixture.apply).toBe('')
  expect(preview).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent(/unrelated YAML changes/)
  click('Remove header 2')
  click('Remove header 1')
  fireEvent.click(preview)
  expect(fixture.apply).toBe('')
  expect(preview).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent(/unrelated YAML changes/)
})
