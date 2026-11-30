// The vendored contract and the local executors must describe exactly the same
// tool surface: same names, same read/write class, same argument schema. The
// module throws at load if a contract tool has no executor, so this file also
// pins the direction that cannot throw: an executor the contract does not list.
//
// scripts/check-tools-contract.mjs re-checks the vendored copy against the
// sibling CoreC manifest; this test is the in-repo half that runs everywhere.
import { describe, expect, it } from 'vitest'
import { assistantTools } from '@/features/assistant/tools'
import contract from '@/features/assistant/tools.contract.json'

interface ContractTool {
  name: string
  title: string
  class: 'read' | 'write'
  write: boolean
  description: string
  input_schema: Record<string, unknown>
  danger: 'none' | 'medium' | 'high'
  rest: { method: 'GET' | 'POST'; path: string }
}

const tools = contract.tools as ContractTool[]

describe('tool contract', () => {
  it('publishes at least one read tool and the four control verbs', () => {
    const writes = tools.filter((t) => t.write).map((t) => t.name)
    expect(writes.sort()).toEqual(['ack_alert', 'pause_driver', 'resume_driver', 'write_tag'])
    expect(tools.filter((t) => !t.write).length).toBeGreaterThan(0)
  })

  it('has a unique name per tool', () => {
    const names = tools.map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('declares object schemas and complete safety metadata for every tool', () => {
    for (const t of tools) {
      expect(t.title.length, `${t.name} title`).toBeGreaterThan(0)
      expect(t.input_schema.type, `${t.name} type`).toBe('object')
      expect(typeof t.input_schema.properties, `${t.name} properties`).toBe('object')
      expect(t.description.length, `${t.name} description`).toBeGreaterThan(0)
      expect(t.class, `${t.name} class`).toBe(t.write ? 'write' : 'read')
      expect(['none', 'medium', 'high']).toContain(t.danger)
      expect(['GET', 'POST']).toContain(t.rest.method)
      expect(t.rest.path.startsWith('/')).toBe(true)
      expect(t.rest.path).not.toContain('?')
    }
  })

  it('registers exactly the contract tools in the enabled surface', () => {
    const registered = assistantTools(true)
      .map((t) => t.name)
      .sort()
    expect(registered).toEqual(tools.map((t) => t.name).sort())
  })

  it('consumes title, class, danger, REST mapping, description and schema from the contract', () => {
    for (const spec of assistantTools(true)) {
      const entry = tools.find((t) => t.name === spec.name)
      expect(entry, `${spec.name} in contract`).toBeDefined()
      expect(spec.toolClass).toBe(entry?.class)
      expect(spec.title).toBe(entry?.title)
      expect(spec.danger).toBe(entry?.danger)
      expect(spec.rest).toEqual(entry?.rest)
      expect(spec.description).toBe(entry?.description)
      expect(spec.schema).toEqual(entry?.input_schema)
    }
  })

  it('keeps REST method separate from model-side read/write classification', () => {
    const validation = tools.find((tool) => tool.name === 'validate_configs')
    expect(validation).toMatchObject({
      class: 'read',
      write: false,
      danger: 'none',
      rest: { method: 'POST', path: '/configs/validate' },
    })
    expect(tools.find((tool) => tool.name === 'write_tag')).toMatchObject({
      class: 'write',
      write: true,
      danger: 'high',
      rest: { method: 'POST', path: '/write' },
    })
  })

  it('hides every write tool when writes are off', () => {
    const names = assistantTools(false).map((t) => t.name)
    for (const t of tools.filter((x) => x.write)) {
      expect(names, `${t.name} must be absent`).not.toContain(t.name)
    }
    expect(names).toContain('validate_configs')
  })
})
