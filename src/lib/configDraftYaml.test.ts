import { describe, expect, it } from 'vitest'
import { patchConfigSource } from '@/lib/configDraftYaml'
import { parseConfigYaml } from '@/lib/configYaml'

describe('patchConfigSource', () => {
  it('preserves CRLF, comments, quotes and placeholders in block and flow structures', () => {
    const yaml = `# station\r\nglobal: {log-level: "info", api: {secret: "\${KEY}"}} # note\r\ndrivers:\r\n  - name: 'alpha' # label\r\n`
    const next = yaml.replace('info', 'debug').replace('alpha', 'beta')
    expect(patchConfigSource(yaml, parseConfigYaml(next))).toBe(next)
    expect(patchConfigSource(next, parseConfigYaml(next))).toBe(next)
  })

  it.each([
    'global: {}\n',
    'global: {log-level: info}\n',
    'global:\n  log-level: info # untouched\n',
  ])('merges a new nested field without changing existing values: %s', (source) => {
    const target = parseConfigYaml(source)
    target.global = { ...target.global, engine: { workers: 3 } }
    const patched = patchConfigSource(source, target)
    expect(patched).toContain('workers: 3')
    if (source.includes('#')) expect(patched).toContain('log-level: info # untouched')
  })

  it.each([
    [
      'drivers:\r\n  - name: "one" # label\r\n# end\r\nnode: {}\r\n',
      'drivers:\r\n  - name: "one" # label\r\n  - name: two\r\n# end\r\nnode: {}\r\n',
    ],
    ['drivers: [{name: one}, ] # note', 'drivers: [{name: one}, {name: two}, ] # note'],
    ['drivers: [] # empty', 'drivers: [{name: two}] # empty'],
    ['drivers:\n- name: one # note', 'drivers:\n- name: one # note\n- name: two'],
  ])('appends to an existing collection in place: %s', (source, expected) => {
    expect(patchConfigSource(source, parseConfigYaml(expected))).toBe(expected)
  })

  it('does not claim unsupported structural edits or invalid drafts are lossless', () => {
    expect(patchConfigSource('broken: [', {})).toBeNull()
    expect(patchConfigSource('global:\n  log-level: info\n', {})).toBeNull()
    expect(patchConfigSource('drivers: [{name: one}]', { drivers: [] })).toBeNull()
    expect(
      patchConfigSource(
        'drivers: [{name: one}] # keep',
        parseConfigYaml('drivers: [{name: two}, {name: one}]'),
      ),
    ).toBeNull()
    expect(
      patchConfigSource('name: &name A\ncopy: *name', parseConfigYaml('name: B\ncopy: A')),
    ).toBeNull()
  })
})
