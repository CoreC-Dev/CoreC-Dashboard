import { describe, expect, it } from 'vitest'
import { dependencies, replacementOptions, replaceTransport } from '@/lib/entityDependencies'
import {
  driverRelations,
  type RuleSource,
  ruleOutlets,
  runtimeSources,
  stopsWithoutOutlet,
} from '@/lib/ruleDependencies'
import type { CoreCConfig, RuleConfig } from '@/types/config'

const driver = { name: 'plc1', tags: [{ name: 'temp' }, { name: 'driver-side' }] }
const rule = (match: string, name = 'r'): RuleConfig => ({
  name,
  match,
  action: 'forward',
  target: 'primary',
})
const relation = (match: string, groups?: CoreCConfig['rule-groups']) =>
  driverRelations({ driver, rules: [rule(match)], groups })[0]?.relation

describe('driver relations', () => {
  it.each([
    ['ALL', 'required'],
    ['all', 'required'],
    ["driver == 'plc1'", 'required'],
    ['driver == "plc2"', undefined],
    ['driver != "plc1"', undefined],
    ['driver != "plc2"', 'required'],
    ['driver contains "plc"', 'required'],
    ["driver prefix 'pl' && driver suffix '1'", 'required'],
    ['!(driver == "plc1")', undefined],
    ['driver == "plc2" && value > 5', undefined],
    ["value > 80 && driver == 'plc1'", 'possible'],
    ['driver == "plc2" || (driver == "plc1" && tag == "temp")', 'possible'],
    ['driver == "plc1" || (tag == "other" && value > 1)', 'required'],
    ['tag == "driver-side"', 'possible'],
    ['tag contains "emp"', 'possible'],
    ['tag == "not-here"', undefined],
    ['tag == "a || b"', undefined],
    ['driver =~ /plc(*/', 'unknown'],
    ["driver =~ '^plc'", 'unknown'],
    ['driver', 'unknown'],
    ['driver == "plc1" && (', 'unknown'],
    ['RULE-SET:external', 'unknown'],
    ['SUB-RULE:missing', 'unknown'],
    ['', 'unknown'],
  ])('classifies %s', (match, expected) => expect(relation(match!)).toBe(expected))

  it('includes shared tags for each driver and does not infer missing server file tags', () => {
    const rules = [rule("tag == 'temp'")]
    for (const name of ['a', 'b']) {
      expect(driverRelations({ driver: { ...driver, name }, rules })[0].relation).toBe('possible')
    }
    expect(
      driverRelations({ driver: { name: 'a', 'tags-file': 'tags.yml' }, rules })[0].relation,
    ).toBe('unknown')
  })

  it('resolves nested groups and marks cycles and unresolved references uncertain', () => {
    expect(relation('SUB-RULE:g', { g: [rule('SUB-RULE:h')], h: [rule('driver == "plc1"')] })).toBe(
      'required',
    )
    expect(relation('SUB-RULE:g', { g: [rule('SUB-RULE:g')] })).toBe('unknown')
    expect(relation('SUB-RULE:g', { g: [rule('tag == "missing"')] })).toBeUndefined()
    const payload = [{ ...rule('r'), type: 'sub-rule' }]
    expect(runtimeSources(payload, { rules: [rule('SUB-RULE:g')] })[0].match).toBe('SUB-RULE:g')
    expect(runtimeSources(payload, null)[0].match).toBe('')
    expect(runtimeSources([{ ...rule('r'), type: 'rule-set' }], null)[0].match).toBe('RULE-SET:?')
  })

  it('keeps disabled and unreachable references out of active traversal, including fallback', () => {
    const rules: RuleSource[] = [
      { ...rule('ALL', 'last'), priority: 100 },
      { ...rule('ALL', 'off'), disabled: true },
      { ...rule('ALL', 'convert'), continue: true },
      rule('value > 0', 'sometimes'),
      rule('ALL', 'stop'),
    ]
    const edges = driverRelations({
      driver,
      rules,
      transports: [{ name: 'primary', fallback: 'backup' }],
    })
    expect(edges.map((e) => [e.rule.name, e.relation])).toEqual([
      ['off', 'disabled'],
      ['convert', 'required'],
      ['sometimes', 'possible'],
      ['stop', 'possible'],
      ['last', 'shadowed'],
    ])
    expect(edges[1].fallbacks).toEqual(['backup'])
    expect(
      driverRelations({ driver, rules: [rule('RULE-SET:file'), rule('ALL')] })[1].relation,
    ).toBe('unknown')
  })
})

describe('transport references', () => {
  const transports = [
    { name: 'primary', fallback: 'backup' },
    { name: 'backup' },
    { name: 'alt' },
    { name: 'chain', fallback: 'primary' },
  ].map((t) => ({ ...t, type: 'mqtt', settings: {} }))
  const config: CoreCConfig = {
    transports,
    rules: [
      rule('ALL'),
      { ...rule('ALL', 'both'), target: 'backup', targets: ['alt'] },
      { ...rule('ALL', 'fan'), targets: ['backup', 'alt'] },
    ],
    'rule-groups': { g: [{ ...rule('ALL', 'legacy'), target: 'backup' }] },
  }
  it('separates structural references from active routes and follows only one fallback hop', () => {
    expect(dependencies('transports', 'backup', config).map((e) => [e.name, e.relation])).toEqual([
      ['primary', 'fallback'],
      ['r', 'fallback'],
      ['both', 'reference'],
      ['fan', 'direct'],
      ['g/legacy', 'reference'],
    ])
    expect(
      dependencies('transports', 'backup', config, [{ ...rule('ALL'), disabled: true }])[1]
        .relation,
    ).toBe('disabled')
    expect(dependencies('drivers', 'plc1', config)[0].fallbacks).toEqual(['backup'])
    expect(ruleOutlets(config.rules![1])).toEqual(['alt'])
    expect(ruleOutlets({ ...rule('ALL'), action: 'drop' })).toEqual([])
    expect(stopsWithoutOutlet({ name: 'r', match: 'ALL', action: 'alert' })).toBe(true)
    expect(
      stopsWithoutOutlet({ name: 'r', match: 'ALL', action: 'transform', continue: true }),
    ).toBe(false)
  })
  it('rewrites exact references without introducing cycles, duplicates or mutating input', () => {
    expect(replacementOptions(config, 'backup')).toEqual(['alt'])
    expect(replaceTransport(config, 'backup', 'primary')).toBeNull()
    expect(replaceTransport(config, 'backup', 'chain')).toBeNull()
    expect(replaceTransport(config, 'backup', 'missing')).toBeNull()
    expect(replacementOptions({ transports: [...transports, transports[0]] }, 'backup')).toEqual([])
    const result = replaceTransport(config, 'backup', 'alt')!
    expect(result.transports?.[0].fallback).toBe('alt')
    expect(result.rules?.[1].target).toBe('alt')
    expect(result.rules?.[2].targets).toEqual(['alt'])
    expect(result['rule-groups']?.g[0].target).toBe('alt')
    expect(config.transports?.[0].fallback).toBe('backup')
  })
})
