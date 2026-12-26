import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { RegistryFieldGrid } from '@/components/wizard/RegistryFieldGrid'
import i18n from '@/i18n'
import {
  getTransportFieldRegistry,
  type SettingsField,
  TRANSPORT_TOPLEVEL_FIELDS,
} from '@/lib/settingsRegistry'
import { MODBUS_CONNECTION_FIELDS } from '@/lib/settingsRegistryTypes'

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

afterEach(cleanup)

describe('RegistryFieldGrid', () => {
  it('renders text fields with labels', () => {
    const fields: SettingsField[] = [
      { key: 'host', label: 'Host', type: 'text', placeholder: 'localhost' },
    ]
    render(<RegistryFieldGrid fields={fields} settings={{}} onChange={() => {}} />)
    expect(screen.getByRole('textbox', { name: 'Host' })).not.toHaveAttribute('aria-describedby')
  })

  it('links labels and help to the actual inputs and select triggers across repeated grids', () => {
    const mqtt = getTransportFieldRegistry('mqtt')!.groups.flatMap((group) => group.fields)
    const fields = [
      ...MODBUS_CONNECTION_FIELDS('localhost'),
      ...mqtt.filter((field) => ['password', 'qos', 'clean-session'].includes(field.key)),
      ...TRANSPORT_TOPLEVEL_FIELDS.filter((field) => field.key === 'fallback'),
    ]
    const { container } = render(
      [1, 2].map((key) => (
        <RegistryFieldGrid
          key={key}
          fields={fields}
          settings={{ qos: 1, 'clean-session': true }}
          transportNames={['backup']}
          onChange={() => {}}
        />
      )),
    )
    for (const key of ['host', 'port', 'timeout', 'password', 'qos', 'cleanSession', 'fallback']) {
      const label = i18n.t(`settings.${key}`)
      const controls = screen.getAllByLabelText(label)
      expect(controls).toHaveLength(2)
      for (const control of controls) {
        expect(control).toHaveAccessibleName(label)
        expect(control).toHaveAccessibleDescription(i18n.t(`settings.${key}Help`))
        if (['qos', 'cleanSession', 'fallback'].includes(key))
          expect(control).toHaveRole('combobox')
        else expect(control.tagName).toBe('INPUT')
      }
    }
    expect(screen.getAllByRole('textbox', { name: 'Host' })[0]).toBeRequired()
    expect(screen.getAllByLabelText('Password')[0]).toHaveAttribute('type', 'password')
    const ids = Array.from(container.querySelectorAll('[id]'), (node) => node.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('renders object field as a sub-grid with sub-field labels', () => {
    const fields: SettingsField[] = [
      {
        key: 'parser',
        label: 'Parser',
        type: 'object',
        help: 'settings.parserHelp',
        subFields: [
          { key: 'type', label: 'Parser Type', type: 'text' },
          { key: 'driver', label: 'Parser Driver', type: 'text' },
        ],
      },
    ]
    render(
      <RegistryFieldGrid
        fields={fields}
        settings={{ parser: { type: 'jsonpath' } }}
        onChange={() => {}}
      />,
    )
    expect(screen.getByRole('group', { name: 'Parser' })).toHaveAccessibleDescription(
      i18n.t('settings.parserHelp'),
    )
    expect(screen.getByRole('textbox', { name: 'Parser Type' })).toHaveValue('jsonpath')
    expect(screen.getByRole('textbox', { name: 'Parser Driver' })).toBeInTheDocument()
  })

  it('object field onChange updates nested sub-field', () => {
    const fields: SettingsField[] = [
      {
        key: 'parser',
        label: 'Parser',
        type: 'object',
        subFields: [{ key: 'type', label: 'Parser Type', type: 'text' }],
      },
    ]
    let captured: Record<string, unknown> = {}
    render(
      <RegistryFieldGrid
        fields={fields}
        settings={{ parser: { type: 'default' } }}
        onChange={(key, val) => {
          captured = { [key]: val }
        }}
      />,
    )
    const input = screen.getByDisplayValue('default')
    fireEvent.change(input, { target: { value: 'jsonpath' } })
    expect(captured.parser).toEqual({ type: 'jsonpath' })
  })

  it('object field works with empty/undefined settings value', () => {
    const fields: SettingsField[] = [
      {
        key: 'parser',
        label: 'Parser',
        type: 'object',
        subFields: [{ key: 'type', label: 'Parser Type', type: 'text' }],
      },
    ]
    render(<RegistryFieldGrid fields={fields} settings={{}} onChange={() => {}} />)
    // Sub-field label should still render even without existing value
    expect(screen.getAllByText('Parser Type').length).toBeGreaterThan(0)
  })
})
