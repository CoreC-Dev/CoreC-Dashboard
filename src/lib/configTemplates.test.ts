import { describe, expect, it } from 'vitest'
import { validateFullConfig } from '@/lib/configSchema'
import { CONFIG_TEMPLATES, DEFAULT_SAMPLE_YAML } from '@/lib/configTemplates'
import { parseConfigYaml } from '@/lib/configYaml'

describe('configTemplates', () => {
  it('never starts the editor with a known API secret or a public broker', () => {
    const sample = parseConfigYaml(DEFAULT_SAMPLE_YAML)
    expect(sample.global?.api?.listen).toBe('127.0.0.1:9090')
    expect(sample.global?.api?.secret).toMatch(/^[0-9a-f]{32}$/)
    expect(sample.transports?.[0]?.settings.broker).toBe('tcp://broker.example.com:1883')
    expect(validateFullConfig(sample).valid).toBe(true)
  })

  it('uses the CoreC MQTT settings and routable targets for every preset', () => {
    for (const template of CONFIG_TEMPLATES) {
      const config = parseConfigYaml(template.yaml)
      const sinks = new Set(config.transports?.map((t) => t.name))
      for (const transport of config.transports ?? []) {
        if (transport.type !== 'mqtt') continue
        expect(transport.settings).not.toHaveProperty('topic')
        if (!transport.settings['data-topic'])
          expect(transport.settings['topic-template']).toBeTruthy()
      }
      for (const rule of config.rules ?? []) {
        for (const target of rule.targets ?? (rule.target ? [rule.target] : []))
          expect(sinks.has(target)).toBe(true)
      }
    }
  })

  it('has at least 5 templates', () => {
    expect(CONFIG_TEMPLATES.length).toBeGreaterThanOrEqual(5)
  })

  it('all templates have unique IDs', () => {
    const ids = CONFIG_TEMPLATES.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('all templates have required fields', () => {
    for (const t of CONFIG_TEMPLATES) {
      expect(t.id).toBeTruthy()
      expect(t.name).toBeTruthy()
      expect(t.description).toBeTruthy()
      expect(t.category).toBeTruthy()
      expect(t.icon).toBeTruthy()
      expect(t.yaml).toBeTruthy()
      expect(t.yaml.length).toBeGreaterThan(0)
    }
  })

  it('covers all 4 categories', () => {
    const categories = new Set(CONFIG_TEMPLATES.map((t) => t.category))
    expect(categories.has('industrial')).toBe(true)
    expect(categories.has('iot')).toBe(true)
    expect(categories.has('relay')).toBe(true)
    expect(categories.has('blank')).toBe(true)
  })

  it('all templates parse as valid YAML', () => {
    for (const t of CONFIG_TEMPLATES) {
      const config = parseConfigYaml(t.yaml)
      expect(config).toBeDefined()
      expect(Object.keys(config).length).toBeGreaterThan(0)
    }
  })

  it('non-blank templates pass validateFullConfig', () => {
    for (const t of CONFIG_TEMPLATES) {
      if (t.id === 'blank') continue // blank template has no drivers/transports, expected to fail
      const config = parseConfigYaml(t.yaml)
      const result = validateFullConfig(config)
      if (!result.valid) {
        console.error(`Template "${t.id}" validation errors:`, result.errors)
      }
      expect(result.valid).toBe(true)
    }
  })

  it('blank template has minimal structure', () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 'blank')!.yaml)
    expect(config).toBeDefined()
    expect(config.node).toBeDefined()
    expect(config.global).toBeDefined()
  })

  it('modbus-mqtt template has modbus-tcp driver and mqtt transport', () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 'modbus-mqtt')!.yaml)
    expect(config.drivers?.[0]?.type).toBe('modbus-tcp')
    expect(config.transports?.[0]?.type).toBe('mqtt')
  })

  it('opcua-http template has opcua driver and http transport', () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 'opcua-http')!.yaml)
    expect(config.drivers?.[0]?.type).toBe('opcua')
    expect(config.transports?.[0]?.type).toBe('http')
  })

  it('s7-mqtt-transform template has transform rule', () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 's7-mqtt-transform')!.yaml)
    const transformRule = config.rules?.find((r) => r.action === 'transform')
    expect(transformRule).toBeDefined()
    expect(transformRule?.transform).toBeDefined()
    expect(transformRule?.transform?.expression).toBe('value * 1.8 + 32')
  })

  it('relay-node template has zero drivers and mirror rule', () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 'relay-node')!.yaml)
    expect(config.drivers ?? []).toHaveLength(0)
    const mirrorRule = config.rules?.find((r) => r.action === 'mirror')
    expect(mirrorRule).toBeDefined()
    expect(mirrorRule?.targets).toBeDefined()
    expect(mirrorRule!.targets!.length).toBeGreaterThanOrEqual(2)
  })

  it('mqtt-http-batch retries MQTT before HTTP backup rather than dual publishing', () => {
    const config = parseConfigYaml(CONFIG_TEMPLATES.find((t) => t.id === 'mqtt-http-batch')!.yaml)
    const cloudMqtt = config.transports?.find((tp) => tp.name === 'cloud-mqtt')
    expect(cloudMqtt).toMatchObject({
      'retry-count': 3,
      'flush-interval': '5s',
      fallback: 'http-backup',
      settings: { 'topic-template': 'corec/flow/{{.Tag}}' },
    })
    expect(config.transports).toContainEqual(
      expect.objectContaining({ name: 'http-backup', type: 'http' }),
    )
    expect(config.rules).toHaveLength(1)
    expect(config.rules?.[0]?.target).toBe('cloud-mqtt')
    expect(config.rules?.[0]?.targets).toBeUndefined()
    expect(config.global?.buffer?.enabled).toBe(true)
  })
})
