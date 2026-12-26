import { describe, expect, it } from 'vitest'
import { registryEdit, registryEditValues, registryToEditFields } from '@/lib/registryAdapter'
import {
  DRIVER_TOPLEVEL_FIELDS,
  getDriverFieldRegistry,
  getTransportFieldRegistry,
  TRANSPORT_TOPLEVEL_FIELDS,
} from '@/lib/settingsRegistry'

describe('registry edit values', () => {
  const fields = registryToEditFields(getTransportFieldRegistry('mqtt'), TRANSPORT_TOPLEVEL_FIELDS)
  const entity = {
    name: 'to-cloud',
    type: 'mqtt' as const,
    settings: {
      qos: 1,
      retained: false,
      password: 'saved',
      'client-id': '001',
      parser: { type: 'default' },
    },
    'retry-count': 3,
  }

  it('round-trips typed server values without adding defaults or populating secrets', () => {
    const { values, secretSavedKeys } = registryEditValues(entity, fields)
    expect(secretSavedKeys.has('password')).toBe(true)
    expect(values.password).toBe('')
    expect(registryEdit(entity, fields, values).changes).toEqual({})
    expect(registryEdit(entity, fields, { ...values, 'retry-count': '03' }).changes).toEqual({})
  })

  it('applies numeric enums, booleans, text and top-level numbers with the registry types', () => {
    const { values } = registryEditValues(entity, fields)
    const edit = registryEdit(entity, fields, {
      ...values,
      qos: '0',
      retained: 'true',
      'client-id': '002',
      'retry-count': '4',
    })
    expect(edit.changes).toEqual({
      settings: { ...entity.settings, qos: 0, retained: true, 'client-id': '002' },
      'retry-count': 4,
    })
    expect(JSON.stringify(edit.preview)).not.toContain('saved')
  })
})

describe('registryToEditFields', () => {
  it('returns empty array for undefined registry', () => {
    expect(registryToEditFields(undefined)).toEqual([])
  })

  it('flattens groups into a flat field list', () => {
    const registry = getDriverFieldRegistry('modbus-tcp')
    expect(registry).toBeDefined()
    const fields = registryToEditFields(registry)
    // Should have multiple fields from multiple groups
    expect(fields.length).toBeGreaterThan(5)
    // Every field should have key, labelKey, kind
    for (const f of fields) {
      expect(f.key).toBeTruthy()
      expect(f.labelKey).toBeTruthy()
      expect(['text', 'number', 'select']).toContain(f.kind)
    }
  })

  it('appends top-level fields after settings fields', () => {
    const registry = getDriverFieldRegistry('modbus-tcp')
    const fields = registryToEditFields(registry, DRIVER_TOPLEVEL_FIELDS)
    const keys = fields.map((f) => f.key)
    // Top-level fields should be at the end
    expect(keys).toContain('tags-file')
    expect(keys).toContain('tags-interval')
    const tagsFileIdx = keys.indexOf('tags-file')
    const tagsIntervalIdx = keys.indexOf('tags-interval')
    // Settings fields should come before top-level fields
    const lastSettingsIdx = Math.max(
      ...keys
        .map((k, i) => (k !== 'tags-file' && k !== 'tags-interval' ? i : -1))
        .filter((i) => i >= 0),
    )
    expect(tagsFileIdx).toBeGreaterThan(lastSettingsIdx)
    expect(tagsIntervalIdx).toBeGreaterThan(lastSettingsIdx)
  })

  it('maps FieldType → kind correctly', () => {
    const registry = getDriverFieldRegistry('modbus-tcp')!
    const fields = registryToEditFields(registry)
    // host is type 'text' → kind 'text'
    const host = fields.find((f) => f.key === 'host')
    expect(host?.kind).toBe('text')
    // port is type 'number' → kind 'number'
    const port = fields.find((f) => f.key === 'port')
    expect(port?.kind).toBe('number')
  })

  it('maps enum type to select kind with options', () => {
    const registry = getDriverFieldRegistry('opcua')!
    const fields = registryToEditFields(registry)
    const securityPolicy = fields.find((f) => f.key === 'security-policy')
    expect(securityPolicy?.kind).toBe('select')
    expect(securityPolicy?.options).toBeDefined()
    expect(securityPolicy!.options!.length).toBeGreaterThan(0)
  })

  it('derives placeholder from default when placeholder is absent', () => {
    const registry = getDriverFieldRegistry('modbus-tcp')!
    const fields = registryToEditFields(registry)
    // port has default 502 → placeholder '502'
    const port = fields.find((f) => f.key === 'port')
    expect(port?.placeholder).toBe('502')
  })

  it('maps duration type to text kind', () => {
    const registry = getDriverFieldRegistry('modbus-tcp')!
    const fields = registryToEditFields(registry)
    // timeout is type 'duration' → kind 'text'
    const timeout = fields.find((f) => f.key === 'timeout')
    expect(timeout?.kind).toBe('text')
  })

  it('works for transports with top-level fields', () => {
    const registry = getTransportFieldRegistry('mqtt')!
    const fields = registryToEditFields(registry, TRANSPORT_TOPLEVEL_FIELDS)
    expect(fields.length).toBeGreaterThan(5)
    // Should include transport top-level fields
    const keys = fields.map((f) => f.key)
    expect(keys).toContain('batch-size')
    expect(keys).toContain('flush-interval')
  })

  it('DOCUMENTED: registry has reconnect fields that detail arrays lack for some drivers', () => {
    for (const type of ['modbus-tls', 'modbus-rtu', 's7', 'opcua']) {
      const registry = getDriverFieldRegistry(type)!
      const fields = registryToEditFields(registry)
      expect(fields.some((f) => f.key === 'reconnect-interval')).toBe(true)
    }
  })

  it('DOCUMENTED: OPCUA registry has 4 security-policy options (detail page has 6)', () => {
    const registry = getDriverFieldRegistry('opcua')!
    const fields = registryToEditFields(registry)
    const securityPolicy = fields.find((f) => f.key === 'security-policy')
    expect(securityPolicy?.options?.length).toBe(4)
  })

  it('DOCUMENTED: modbus-tls registry port default is 802 (detail page placeholder is 502)', () => {
    // 802 is the correct default port for modbus-tls. Assert the registry's
    // value flows through the adapter.
    const registry = getDriverFieldRegistry('modbus-tls')!
    const fields = registryToEditFields(registry)
    const port = fields.find((f) => f.key === 'port')
    expect(port?.placeholder).toBe('802')
  })

  it('every driver registry field is tagged with a group (settings|top)', () => {
    for (const type of ['modbus-tcp', 'modbus-rtu', 'modbus-tls', 's7', 'opcua']) {
      const fields = registryToEditFields(getDriverFieldRegistry(type), DRIVER_TOPLEVEL_FIELDS)
      for (const f of fields) {
        expect(['settings', 'top']).toContain(f.group)
      }
      // tags-file / tags-interval are top-level fields.
      const tagsFile = fields.find((f) => f.key === 'tags-file')
      expect(tagsFile?.group).toBe('top')
    }
  })

  it('registry boolean fields render as true/false select with boolean flag', () => {
    // mqtt clean-session / retained are boolean in the registry.
    const fields = registryToEditFields(
      getTransportFieldRegistry('mqtt')!,
      TRANSPORT_TOPLEVEL_FIELDS,
    )
    const cleanSession = fields.find((f) => f.key === 'clean-session')!
    expect(cleanSession.kind).toBe('select')
    expect(cleanSession.options).toEqual(['true', 'false'])
    expect(cleanSession.boolean).toBe(true)
    expect(cleanSession.group).toBe('settings')
  })

  it('skips object (composite) fields like parser', () => {
    // The parser field is type 'object' — it should NOT appear in the flat
    // edit-field list (detail pages use Monaco YAML for nested objects).
    const mqttFields = registryToEditFields(getTransportFieldRegistry('mqtt')!)
    expect(mqttFields.some((f) => f.key === 'parser')).toBe(false)

    const httpFields = registryToEditFields(getTransportFieldRegistry('http')!)
    expect(httpFields.some((f) => f.key === 'parser')).toBe(false)
  })

  it('http headers field is present in edit fields', () => {
    const httpFields = registryToEditFields(getTransportFieldRegistry('http')!)
    expect(httpFields.some((f) => f.key === 'headers')).toBe(true)
  })

  it('transport curated edit keys all resolve in the registry', () => {
    // Guards the TransportDetailPage curated key list: every key must exist
    // in the registry so no field silently disappears from the edit form.
    const mqttKeys = new Set([
      'broker',
      'topic-template',
      'client-id',
      'qos',
      'data-topic',
      'command-topic',
      'retained',
      'clean-session',
      'keep-alive',
      'connect-timeout',
      'publish-timeout',
      'auto-reconnect',
      'username',
      'password',
      'retry-count',
      'buffer-size',
    ])
    const httpKeys = new Set([
      'url',
      'method',
      'headers',
      'webhook-addr',
      'webhook-path',
      'webhook-secret',
      'timeout',
      'max-idle-conns',
      'idle-conn-timeout',
      'batch-size',
      'flush-interval',
      'retry-count',
      'buffer-size',
    ])
    const mqttAll = new Set(
      registryToEditFields(getTransportFieldRegistry('mqtt')!, TRANSPORT_TOPLEVEL_FIELDS).map(
        (f) => f.key,
      ),
    )
    const httpAll = new Set(
      registryToEditFields(getTransportFieldRegistry('http')!, TRANSPORT_TOPLEVEL_FIELDS).map(
        (f) => f.key,
      ),
    )
    for (const k of mqttKeys) expect(mqttAll.has(k)).toBe(true)
    for (const k of httpKeys) expect(httpAll.has(k)).toBe(true)
  })

  it('maps registry password fields to the password kind — never plain text', () => {
    const mqtt = registryToEditFields(getTransportFieldRegistry('mqtt')!)
    expect(mqtt.find((f) => f.key === 'password')?.kind).toBe('password')
    // The username beside it stays a normal text field.
    expect(mqtt.find((f) => f.key === 'username')?.kind).toBe('text')

    const notify = registryToEditFields(getTransportFieldRegistry('notify')!)
    expect(notify.find((f) => f.key === 'smtp-pass')?.kind).toBe('password')

    const opcua = registryToEditFields(getDriverFieldRegistry('opcua')!)
    expect(opcua.find((f) => f.key === 'password')?.kind).toBe('password')
  })
})
