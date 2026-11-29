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
  write: boolean
  description: string
  input_schema: Record<string, unknown>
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

  it('declares an object argument schema with a properties map for every tool', () => {
    for (const t of tools) {
      expect(t.input_schema.type, `${t.name} type`).toBe('object')
      expect(typeof t.input_schema.properties, `${t.name} properties`).toBe('object')
      expect(t.description.length, `${t.name} description`).toBeGreaterThan(0)
    }
  })

  it('registers exactly the contract tools in the enabled surface', () => {
    const registered = assistantTools(true)
      .map((t) => t.name)
      .sort()
    expect(registered).toEqual(tools.map((t) => t.name).sort())
  })

  it('takes class, description and schema from the contract, not from local copies', () => {
    for (const spec of assistantTools(true)) {
      const entry = tools.find((t) => t.name === spec.name)
      expect(entry, `${spec.name} in contract`).toBeDefined()
      expect(spec.toolClass).toBe(entry?.write ? 'write' : 'read')
      expect(spec.description).toBe(entry?.description)
      expect(spec.schema).toEqual(entry?.input_schema)
    }
  })

  it('hides every write tool when writes are off', () => {
    const names = assistantTools(false).map((t) => t.name)
    for (const t of tools.filter((x) => x.write)) {
      expect(names, `${t.name} must be absent`).not.toContain(t.name)
    }
    expect(names).toContain('validate_configs')
  })
})
