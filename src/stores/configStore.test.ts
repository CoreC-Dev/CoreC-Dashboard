import { beforeEach, describe, expect, it } from 'vitest'
import { isSeedBlocked, useConfigStore } from '@/stores/configStore'
import type {
  CoreCConfig,
  DriverConfig,
  RuleConfig,
  RuleProviderConfig,
  TransportConfig,
} from '@/types/config'

// A minimal valid config for testing.
const baseConfig: CoreCConfig = {
  global: {
    'log-level': 'info',
    api: { listen: '0.0.0.0:9090', secret: 'test-secret-token' },
  },
  drivers: [
    {
      name: 'plc-modbus',
      type: 'modbus-tcp',
      settings: { host: '192.168.1.100', port: 502, 'slave-id': 1, timeout: '3s' },
      tags: [{ name: 'temperature', address: '40001', type: 'float32', interval: '1s' }],
    },
  ],
  transports: [
    {
      name: 'cloud-mqtt',
      type: 'mqtt',
      settings: { broker: 'tcp://broker.emqx.io:1883', 'client-id': 'edge-01', qos: 1 },
    },
  ],
  rules: [
    {
      name: 'high-temp',
      match: "tag == 'temperature' && value > 95",
      action: 'alert',
      target: 'cloud-mqtt',
      priority: 1,
    },
  ],
  'rule-providers': [
    {
      name: 'external-rules',
      type: 'file',
      path: '/etc/corec/rules/external.yaml',
      interval: '30s',
    },
  ],
  'rule-groups': {
    'filter-group': [
      {
        name: 'temp-filter',
        match: 'tag contains "temp"',
        action: 'forward',
        target: 'cloud-mqtt',
        priority: 10,
      },
    ],
  },
}

const newDriver: DriverConfig = {
  name: 'sensor-s7',
  type: 's7',
  settings: { host: '192.168.1.200', port: 102, rack: 0, slot: 2 },
  tags: [{ name: 'motor_speed', address: 'DB1.DBW4', type: 'uint16', interval: '1s' }],
}

const newTransport: TransportConfig = {
  name: 'mes-http',
  type: 'http',
  settings: { url: 'http://localhost:8080/api/v1/telemetry', method: 'POST' },
}

const newRule: RuleConfig = {
  name: 'catch-all',
  match: 'ALL',
  action: 'forward',
  target: 'cloud-mqtt',
  priority: 999,
}

beforeEach(() => {
  useConfigStore.getState().reset()
})

function loadBaseConfig() {
  useConfigStore.setState({ workingConfig: baseConfig, savedConfig: baseConfig })
}

describe('configStore — loading', () => {
  it('loadFromYaml parses YAML and sets working+saved', () => {
    const yaml = `
global:
  log-level: debug
drivers:
  - name: d1
    type: modbus-tcp
    settings: { host: 10.0.0.1 }
    tags:
      - name: t1
        address: "40001"
        type: float32
`
    expect(useConfigStore.getState().loadFromYaml(yaml, '"base"')).toBeNull()
    const s = useConfigStore.getState()
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.workingConfig?.drivers?.[0]?.name).toBe('d1')
    expect(s.savedConfig).toEqual(s.workingConfig)
    expect(s.workingETag).toBe('"base"')
    expect(s.savedETag).toBe('"base"')
    expect(s.dirty).toBe(false)
  })

  it('loadFromYaml returns a parse error without creating an initial baseline', () => {
    const before = useConfigStore.getState()
    expect(before.loadFromYaml('{ invalid yaml: : :', '"invalid"')).toMatch(/\S/)
    expect(useConfigStore.getState()).toBe(before)
    expect(before.workingConfig).toBeNull()
    expect(before.savedConfig).toBeNull()
  })

  it.each(['loadFromYaml', 'replaceFromServer'] as const)(
    '%s returns the parser error and preserves the draft, baseline and revisions',
    (load) => {
      const store = useConfigStore.getState()
      expect(store.seedFromServer('global: { log-level: info }', '"base"')).toBeNull()
      expect(store.loadFromYaml('global: { log-level: warn }', '"draft"')).toBeNull()
      const before = useConfigStore.getState()
      const error = before[load]('not a mapping', '"invalid"')
      expect(error).toContain('Config root must be a YAML mapping')
      expect(useConfigStore.getState()).toBe(before)
      expect(before.workingConfig?.global?.['log-level']).toBe('warn')
      expect(before.savedConfig?.global?.['log-level']).toBe('info')
      expect(before.workingETag).toBe('"draft"')
      expect(before.savedETag).toBe('"base"')
      expect(before.dirty).toBe(true)
    },
  )

  it('resetToEmpty starts a fresh empty config marked dirty', () => {
    // Default seedStatus 'idle' (auto-load not started) must not block the
    // flow where the user deliberately starts from scratch.
    useConfigStore.getState().resetToEmpty()
    const s = useConfigStore.getState()
    expect(s.workingConfig).toEqual({})
    expect(s.savedConfig).toBeNull()
    expect(s.dirty).toBe(true)
  })

  it('resetToEmpty is blocked while the server config is still loading', () => {
    useConfigStore.getState().markSeedLoading()
    const s = useConfigStore.getState()
    expect(s.resetToEmpty()).toBe(false)
    expect(useConfigStore.getState()).toBe(s)
    expect(s.workingConfig).toBeNull()
    expect(s.savedConfig).toBeNull()
    expect(s.dirty).toBe(false)
    expect(s.seedError).toBeNull()
  })

  it('resetToEmpty is blocked after the server config failed to load', () => {
    useConfigStore.getState().markSeedFailed('backend restarting')
    const s = useConfigStore.getState()
    expect(s.resetToEmpty()).toBe(false)
    expect(useConfigStore.getState()).toBe(s)
    expect(s.workingConfig).toBeNull()
    expect(s.savedConfig).toBeNull()
    expect(s.seedError).toBe('backend restarting')
    expect(isSeedBlocked(s)).toBe(true)
  })

  it('rejects upserts without creating a draft or overwriting a seed failure', () => {
    useConfigStore.getState().markSeedFailed('backend restarting')
    const s = useConfigStore.getState()
    const tag = { name: 'derived', expr: 'temperature + 1', type: 'float32', interval: '1s' }
    expect(s.upsertDriver(newDriver)).toBe(false)
    expect(s.upsertTransport(newTransport)).toBe(false)
    expect(s.upsertRule(newRule)).toBe(false)
    expect(s.upsertRuleProvider({ name: 'x', type: 'file', path: '/x.yaml' })).toBe(false)
    expect(s.upsertRuleGroup('group', [])).toBe(false)
    expect(s.upsertDerivedTag(tag)).toBe(false)
    expect(useConfigStore.getState()).toBe(s)
    expect(s.seedError).toBe('backend restarting')
    expect(s.workingConfig).toBeNull()
    expect(s.dirty).toBe(false)
  })

  it('resetToEmpty is allowed when the seed status is ready', () => {
    useConfigStore.getState().markSeedReady()
    const ok = useConfigStore.getState().resetToEmpty()
    expect(ok).toBe(true)
    expect(useConfigStore.getState().workingConfig).toEqual({})
  })

  it('resetToEmpty is allowed when a saved baseline exists even if a later refetch failed', () => {
    // Seeded once (e.g. previous page), then a background refetch failed:
    // the stale status must not block — the baseline protects the Apply.
    useConfigStore.setState({ savedConfig: baseConfig, seedStatus: 'failed' })
    const ok = useConfigStore.getState().resetToEmpty()
    expect(ok).toBe(true)
    expect(useConfigStore.getState().workingConfig).toEqual({ global: baseConfig.global })
  })

  it('isSeedBlocked reflects the guard predicate', () => {
    expect(isSeedBlocked({ savedConfig: null, seedStatus: 'idle' })).toBe(false)
    expect(isSeedBlocked({ savedConfig: null, seedStatus: 'loading' })).toBe(true)
    expect(isSeedBlocked({ savedConfig: null, seedStatus: 'failed' })).toBe(true)
    expect(isSeedBlocked({ savedConfig: null, seedStatus: 'ready' })).toBe(false)
    expect(isSeedBlocked({ savedConfig: baseConfig, seedStatus: 'failed' })).toBe(false)
  })

  it('resetToEmpty preserves global from savedConfig', () => {
    useConfigStore.setState({ savedConfig: baseConfig, savedETag: '"base"' })
    expect(useConfigStore.getState().resetToEmpty()).toBe(true)
    const s = useConfigStore.getState()
    expect(s.workingConfig).toEqual({ global: baseConfig.global })
    expect(s.savedConfig).toEqual(baseConfig)
    expect(s.workingETag).toBe('"base"')
    expect(s.savedETag).toBe('"base"')
    expect(s.dirty).toBe(true)
  })

  it('seedFromServer seeds both working and saved when store is empty', () => {
    const yaml = `
global:
  log-level: debug
  api:
    listen: ':9090'
    secret: secret123
`
    useConfigStore.getState().seedFromServer(yaml)
    const s = useConfigStore.getState()
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    expect(s.dirty).toBe(false)
  })

  it('seedFromServer backfills savedConfig and merges global in race condition', () => {
    expect(useConfigStore.getState().resetToEmpty()).toBe(true)
    expect(useConfigStore.getState().upsertDriver(newDriver)).toBe(true)
    const yaml = `
global:
  api:
    listen: ':9090'
    secret: secret123
`
    expect(useConfigStore.getState().seedFromServer(yaml, '"base"')).toBeNull()
    const s = useConfigStore.getState()
    expect(s.savedConfig?.global?.api?.listen).toBe(':9090')
    expect(s.workingConfig?.global?.api?.listen).toBe(':9090')
    expect(s.workingConfig?.global?.api?.secret).toBe('secret123')
    expect(s.workingConfig?.drivers).toEqual([newDriver])
    expect(s.savedConfig?.drivers).toBeUndefined()
    expect(s.workingETag).toBe('"base"')
    expect(s.savedETag).toBe('"base"')
    expect(s.dirty).toBe(true)
  })

  it('seedFromServer is a no-op when both working and saved are set', () => {
    loadBaseConfig()
    const before = useConfigStore.getState()
    expect(before.seedFromServer('global: { log-level: debug }', '"later"')).toBeNull()
    expect(useConfigStore.getState()).toBe(before)
    expect(before.workingConfig).toEqual(baseConfig)
  })
})

describe('configStore — driver CRUD', () => {
  beforeEach(loadBaseConfig)

  it('upsertDriver adds a new driver and marks dirty', () => {
    const ok = useConfigStore.getState().upsertDriver(newDriver)
    expect(ok).toBe(true)
    const s = useConfigStore.getState()
    expect(s.workingConfig?.drivers).toHaveLength(2)
    expect(s.dirty).toBe(true)
  })

  it('upsertDriver updates an existing driver (same name)', () => {
    const updated: DriverConfig = {
      ...baseConfig.drivers![0],
      settings: { host: '10.0.0.99', port: 502, 'slave-id': 1, timeout: '3s' },
    }
    const ok = useConfigStore.getState().upsertDriver(updated)
    expect(ok).toBe(true)
    const s = useConfigStore.getState()
    expect(s.workingConfig?.drivers).toHaveLength(1)
    expect(s.workingConfig?.drivers?.[0]?.settings.host).toBe('10.0.0.99')
  })

  it('upsertDriver works after resetToEmpty', () => {
    useConfigStore.getState().resetToEmpty()
    // resetToEmpty creates {}, so upsertDriver creates the drivers array.
    const ok = useConfigStore.getState().upsertDriver(newDriver)
    expect(ok).toBe(true)
  })

  it('removeDriver removes by name and marks dirty', () => {
    useConfigStore.getState().removeDriver('plc-modbus')
    const s = useConfigStore.getState()
    expect(s.workingConfig?.drivers).toHaveLength(0)
    expect(s.dirty).toBe(true)
  })

  it('findDriver locates by name in working config', () => {
    const d = useConfigStore.getState().findDriver('plc-modbus')
    expect(d?.type).toBe('modbus-tcp')
  })

  it('isDriverNameUnique returns false for existing name', () => {
    expect(useConfigStore.getState().isDriverNameUnique('plc-modbus')).toBe(false)
    expect(useConfigStore.getState().isDriverNameUnique('new-driver')).toBe(true)
  })
})

describe('configStore — transport CRUD', () => {
  beforeEach(loadBaseConfig)

  it('upsertTransport adds a new transport and marks dirty', () => {
    const ok = useConfigStore.getState().upsertTransport(newTransport)
    expect(ok).toBe(true)
    expect(useConfigStore.getState().workingConfig?.transports).toHaveLength(2)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('removeTransport removes by name', () => {
    useConfigStore.getState().removeTransport('cloud-mqtt')
    expect(useConfigStore.getState().workingConfig?.transports).toHaveLength(0)
  })
})

describe('configStore — rule CRUD', () => {
  beforeEach(loadBaseConfig)

  it('upsertRule adds a new rule and marks dirty', () => {
    const ok = useConfigStore.getState().upsertRule(newRule)
    expect(ok).toBe(true)
    expect(useConfigStore.getState().workingConfig?.rules).toHaveLength(2)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('removeRule removes by name', () => {
    useConfigStore.getState().removeRule('high-temp')
    expect(useConfigStore.getState().workingConfig?.rules).toHaveLength(0)
  })
})

describe('configStore — save / revert', () => {
  beforeEach(loadBaseConfig)

  it('markSaved clears dirty and snapshots working as saved', () => {
    useConfigStore.getState().upsertDriver(newDriver)
    expect(useConfigStore.getState().dirty).toBe(true)

    useConfigStore.getState().markSaved()
    const s = useConfigStore.getState()
    expect(s.dirty).toBe(false)
    expect(s.savedConfig?.drivers).toHaveLength(2)
  })

  it('revert discards working changes back to saved', () => {
    useConfigStore.getState().upsertDriver(newDriver)
    expect(useConfigStore.getState().workingConfig?.drivers).toHaveLength(2)

    useConfigStore.setState({ workingETag: '"draft"', savedETag: '"base"' })
    useConfigStore.getState().revert()
    const s = useConfigStore.getState()
    expect(s.workingConfig?.drivers).toHaveLength(1)
    expect(s.workingConfig).toEqual(s.savedConfig)
    expect(s.workingConfig).not.toBe(s.savedConfig)
    expect(s.workingETag).toBe('"base"')
    expect(s.dirty).toBe(false)
  })

  it('revert on never-saved config clears working to null', () => {
    useConfigStore.getState().reset()
    useConfigStore.getState().resetToEmpty()
    useConfigStore.getState().upsertDriver(newDriver)
    useConfigStore.getState().revert()
    expect(useConfigStore.getState().workingConfig).toBeNull()
  })
})

describe('configStore — rule provider CRUD', () => {
  beforeEach(loadBaseConfig)

  it('findRuleProvider locates by name', () => {
    const p = useConfigStore.getState().findRuleProvider('external-rules')
    expect(p).toBeDefined()
    expect(p?.type).toBe('file')
  })

  it('upsertRuleProvider adds a new provider and marks dirty', () => {
    const newProvider: RuleProviderConfig = {
      name: 'extra-rules',
      type: 'file',
      path: '/etc/corec/rules/extra.yaml',
      interval: '1m',
    }
    const ok = useConfigStore.getState().upsertRuleProvider(newProvider)
    expect(ok).toBe(true)
    expect(useConfigStore.getState().workingConfig?.['rule-providers']).toHaveLength(2)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('upsertRuleProvider updates an existing provider (same name)', () => {
    const ok = useConfigStore.getState().upsertRuleProvider({
      name: 'external-rules',
      type: 'file',
      path: '/new/path/rules.yaml',
      interval: '60s',
    })
    expect(ok).toBe(true)
    const providers = useConfigStore.getState().workingConfig?.['rule-providers']
    expect(providers).toHaveLength(1)
    expect(providers?.[0]?.path).toBe('/new/path/rules.yaml')
    expect(providers?.[0]?.interval).toBe('60s')
  })

  it('upsertRuleProvider returns false when no working config', () => {
    useConfigStore.setState({ workingConfig: null })
    const ok = useConfigStore.getState().upsertRuleProvider({
      name: 'x',
      type: 'file',
      path: '/x.yaml',
    })
    expect(ok).toBe(false)
  })

  it('removeRuleProvider removes by name and marks dirty', () => {
    useConfigStore.getState().removeRuleProvider('external-rules')
    expect(useConfigStore.getState().workingConfig?.['rule-providers']).toHaveLength(0)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('isRuleProviderNameUnique returns false for existing name', () => {
    expect(useConfigStore.getState().isRuleProviderNameUnique('external-rules')).toBe(false)
    expect(useConfigStore.getState().isRuleProviderNameUnique('new-provider')).toBe(true)
  })

  it('isRuleProviderNameUnique returns true when no config loaded', () => {
    useConfigStore.setState({ workingConfig: null })
    expect(useConfigStore.getState().isRuleProviderNameUnique('anything')).toBe(true)
  })
})

describe('configStore — rule group CRUD', () => {
  beforeEach(loadBaseConfig)

  it('findRuleGroup locates by name and returns rules array', () => {
    const rules = useConfigStore.getState().findRuleGroup('filter-group')
    expect(rules).toBeDefined()
    expect(rules).toHaveLength(1)
    expect(rules?.[0]?.name).toBe('temp-filter')
  })

  it('upsertRuleGroup adds a new group and marks dirty', () => {
    const newRules: RuleConfig[] = [
      { name: 'sub-1', match: 'value > 100', action: 'drop', priority: 5 },
    ]
    const ok = useConfigStore.getState().upsertRuleGroup('new-group', newRules)
    expect(ok).toBe(true)
    expect(useConfigStore.getState().workingConfig?.['rule-groups']?.['new-group']).toHaveLength(1)
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('upsertRuleGroup updates an existing group (replaces rules)', () => {
    const updatedRules: RuleConfig[] = [
      { name: 'replaced', match: 'ALL', action: 'forward', target: 'cloud-mqtt', priority: 1 },
      { name: 'second', match: 'value < 0', action: 'drop', priority: 2 },
    ]
    const ok = useConfigStore.getState().upsertRuleGroup('filter-group', updatedRules)
    expect(ok).toBe(true)
    const rules = useConfigStore.getState().workingConfig?.['rule-groups']?.['filter-group']
    expect(rules).toHaveLength(2)
    expect(rules?.[0]?.name).toBe('replaced')
  })

  it('upsertRuleGroup rejects an empty name without changing the draft', () => {
    useConfigStore.getState().upsertDriver(newDriver)
    const before = useConfigStore.getState()
    expect(before.upsertRuleGroup('  ', [])).toBe(false)
    expect(useConfigStore.getState()).toBe(before)
    expect(before.workingConfig?.['rule-groups']).toEqual(baseConfig['rule-groups'])
    expect(before.findDriver(newDriver.name)).toEqual(newDriver)
    expect(before.dirty).toBe(true)
  })

  it('upsertRuleGroup trims the group name', () => {
    const ok = useConfigStore.getState().upsertRuleGroup('  spaced-name  ', [])
    expect(ok).toBe(true)
    expect(useConfigStore.getState().workingConfig?.['rule-groups']?.['spaced-name']).toBeDefined()
  })

  it('upsertRuleGroup returns false when no working config', () => {
    useConfigStore.setState({ workingConfig: null })
    const ok = useConfigStore.getState().upsertRuleGroup('test', [])
    expect(ok).toBe(false)
  })

  it('removeRuleGroup removes by name and marks dirty', () => {
    useConfigStore.getState().removeRuleGroup('filter-group')
    expect(
      useConfigStore.getState().workingConfig?.['rule-groups']?.['filter-group'],
    ).toBeUndefined()
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('isRuleGroupNameUnique returns false for existing name', () => {
    expect(useConfigStore.getState().isRuleGroupNameUnique('filter-group')).toBe(false)
    expect(useConfigStore.getState().isRuleGroupNameUnique('new-group')).toBe(true)
  })

  it('isRuleGroupNameUnique returns true when no config loaded', () => {
    useConfigStore.setState({ workingConfig: null })
    expect(useConfigStore.getState().isRuleGroupNameUnique('anything')).toBe(true)
  })
})

describe('configStore — field-level updates', () => {
  beforeEach(loadBaseConfig)

  it('updateGlobalField sets a top-level global field', () => {
    useConfigStore.getState().updateGlobalField('log-level', 'debug')
    expect(useConfigStore.getState().workingConfig?.global?.['log-level']).toBe('debug')
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('updateGlobalField sets a nested api field', () => {
    useConfigStore.getState().updateGlobalField('api.listen', '0.0.0.0:8080')
    expect(useConfigStore.getState().workingConfig?.global?.api?.listen).toBe('0.0.0.0:8080')
  })

  it('updateGlobalField sets a nested engine field', () => {
    useConfigStore.getState().updateGlobalField('engine.workers', 8)
    expect(useConfigStore.getState().workingConfig?.global?.engine?.workers).toBe(8)
  })

  it('updateGlobalField creates nested objects when they do not exist', () => {
    useConfigStore.getState().updateGlobalField('buffer.path', '/data/buf')
    expect(useConfigStore.getState().workingConfig?.global?.buffer?.path).toBe('/data/buf')
  })

  it('updateGlobalField deletes the key when value is undefined', () => {
    useConfigStore.getState().updateGlobalField('log-level', undefined)
    expect(useConfigStore.getState().workingConfig?.global?.['log-level']).toBeUndefined()
  })

  it('updateGlobalField does nothing when no working config', () => {
    useConfigStore.setState({ workingConfig: null })
    useConfigStore.getState().updateGlobalField('log-level', 'debug')
    expect(useConfigStore.getState().workingConfig).toBeNull()
  })

  it('updateNodeField sets a node field', () => {
    useConfigStore.getState().updateNodeField('id', 'node-01')
    expect(useConfigStore.getState().workingConfig?.node?.id).toBe('node-01')
    expect(useConfigStore.getState().dirty).toBe(true)
  })

  it('updateNodeField sets nested subscribe-like array field', () => {
    useConfigStore.getState().updateNodeField('topic-prefix', 'topo-v2')
    expect(useConfigStore.getState().workingConfig?.node?.['topic-prefix']).toBe('topo-v2')
  })
})

describe('configStore — markSavedFromYaml (evaporation regression)', () => {
  // Form edit + divergent YAML apply: the operator edits the FORM (engine
  // workers), switches to YAML, edits the YAML differently (log level), and
  // hot-reloads. The applied YAML must become the saved baseline, while the
  // form edit stays pending — never silently marked as saved.
  const serverYaml = `
global:
  log-level: info
drivers:
  - name: d1
    type: modbus-tcp
    settings: { host: 10.0.0.1 }
    tags:
      - name: t1
        address: "40001"
        type: float32
`
  const yamlModeEdit = `
global:
  log-level: debug
drivers:
  - name: d1
    type: modbus-tcp
    settings: { host: 10.0.0.1 }
    tags:
      - name: t1
        address: "40001"
        type: float32
`

  it('keeps unapplied form edits pending when the applied YAML does not include them', () => {
    useConfigStore.getState().seedFromServer(serverYaml, '"base"')
    // Form-side edit not present in the YAML that will be applied.
    useConfigStore.getState().updateGlobalField('engine.workers', 8)
    expect(useConfigStore.getState().dirty).toBe(true)

    expect(useConfigStore.getState().markSavedFromYaml(yamlModeEdit, '"applied"')).toBeNull()

    const s = useConfigStore.getState()
    // The applied YAML is the server truth → saved baseline.
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    expect(s.savedConfig?.global?.engine?.workers).toBeUndefined()
    // The form edit was never sent — it must survive as a pending edit.
    expect(s.workingConfig?.global?.engine?.workers).toBe(8)
    expect(s.workingETag).toBe('"base"')
    expect(s.savedETag).toBe('"applied"')
    expect(s.dirty).toBe(true)
  })

  it('adopts the applied YAML on both sides when the form has no divergent edits', () => {
    useConfigStore.getState().seedFromServer(serverYaml)
    useConfigStore.getState().markSavedFromYaml(yamlModeEdit)
    const s = useConfigStore.getState()
    expect(s.workingConfig).toEqual(s.savedConfig)
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.dirty).toBe(false)
  })

  it('adopts the applied YAML when the form edits are included in it (synced before apply)', () => {
    useConfigStore.getState().seedFromServer(serverYaml)
    useConfigStore.getState().updateGlobalField('log-level', 'debug')
    // Operator bridged form → YAML before applying, so the YAML carries the edit.
    const syncedYaml = `
global:
  log-level: debug
drivers:
  - name: d1
    type: modbus-tcp
    settings: { host: 10.0.0.1 }
    tags:
      - name: t1
        address: "40001"
        type: float32
`
    useConfigStore.getState().markSavedFromYaml(syncedYaml)
    const s = useConfigStore.getState()
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    expect(s.dirty).toBe(false)
  })

  it('changes nothing and reports the error when the applied YAML cannot be parsed', () => {
    useConfigStore.getState().seedFromServer(serverYaml, '"base"')
    useConfigStore.getState().updateGlobalField('engine.workers', 8)
    const before = useConfigStore.getState()
    expect(before.markSavedFromYaml('{ not yaml : :', '"invalid"')).toMatch(/\S/)
    const s = useConfigStore.getState()
    expect(s).toBe(before)
    expect(s.workingConfig?.global?.engine?.workers).toBe(8)
    expect(s.savedConfig?.global?.['log-level']).toBe('info')
    expect(s.workingETag).toBe('"base"')
    expect(s.savedETag).toBe('"base"')
    expect(s.dirty).toBe(true)
  })
})

describe('configStore — YAML output', () => {
  beforeEach(loadBaseConfig)

  it('getWorkingYaml produces valid YAML with correct content', () => {
    const yaml = useConfigStore.getState().getWorkingYaml()
    expect(yaml).toBeTruthy()
    expect(yaml).toContain('plc-modbus')
    expect(yaml).toContain('cloud-mqtt')
    expect(yaml).toContain('high-temp')
  })

  it('preserves the exact saved text and does not implicitly regenerate a lossy edit', () => {
    const yaml = '# station\nglobal: {log-level: "info"}\ndrivers: [{name: first}]\n'
    const store = useConfigStore.getState()
    store.replaceFromServer(yaml, '"base"')
    store.updateGlobalField('log-level', 'debug')
    expect(store.getWorkingYaml()).toBe(yaml.replace('info', 'debug'))
    store.removeDriver('first')
    expect(store.getWorkingYaml()).toBeNull()
    expect(store.getSavedYaml()).toBe(yaml)
  })

  it('getWorkingYaml returns null when no config loaded', () => {
    useConfigStore.setState({ workingConfig: null })
    expect(useConfigStore.getState().getWorkingYaml()).toBeNull()
  })

  it('getSavedYaml returns null when never saved', () => {
    useConfigStore.getState().reset()
    expect(useConfigStore.getState().getSavedYaml()).toBeNull()
  })
})

describe('configStore — applyGlobalPatch', () => {
  const seedYaml = `
global:
  log-level: info
  api:
    listen: 0.0.0.0:9090
    secret: s3cret
`
  beforeEach(() => {
    useConfigStore.getState().seedFromServer(seedYaml)
  })

  it('mirrors a zero-downtime patch into both sides when clean', () => {
    useConfigStore.getState().applyGlobalPatch('log-level', 'debug')
    const s = useConfigStore.getState()
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.dirty).toBe(false)
  })

  it('keeps a pending edit at the patched path; only the baseline moves', () => {
    useConfigStore.getState().updateGlobalField('log-level', 'warn')
    useConfigStore.getState().applyGlobalPatch('log-level', 'debug')
    const s = useConfigStore.getState()
    // Server truth (and diff baseline) is the patched value…
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    // …but the user's unapplied edit survives and stays visible.
    expect(s.workingConfig?.global?.['log-level']).toBe('warn')
    expect(s.dirty).toBe(true)
  })

  it('mirrors the patch while preserving an unrelated pending edit', () => {
    useConfigStore.getState().updateGlobalField('engine.workers', 8)
    useConfigStore.getState().applyGlobalPatch('log-level', 'debug')
    const s = useConfigStore.getState()
    expect(s.workingConfig?.global?.engine?.workers).toBe(8)
    expect(s.workingConfig?.global?.['log-level']).toBe('debug')
    expect(s.savedConfig?.global?.['log-level']).toBe('debug')
    expect(s.dirty).toBe(true)
  })

  it('is a no-op on an empty store', () => {
    useConfigStore.getState().reset()
    useConfigStore.getState().applyGlobalPatch('log-level', 'debug')
    const s = useConfigStore.getState()
    expect(s.workingConfig).toBeNull()
    expect(s.savedConfig).toBeNull()
    expect(s.dirty).toBe(false)
  })
})
