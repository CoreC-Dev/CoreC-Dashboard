import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const dashboardRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const checkerPath = join(dashboardRoot, 'scripts/check-tools-contract.mjs')
const sourceContractPath = join(dashboardRoot, 'src/features/assistant/tools.contract.json')
let tempRoot
let corecRoot
let vendoredPath
let canonical

function writeContractPair(vendored, manifest = canonical) {
  writeFileSync(vendoredPath, JSON.stringify(vendored))
  const manifestPath = join(corecRoot, 'cmd/corec-mcp/tools_manifest.json')
  mkdirSync(join(corecRoot, 'cmd/corec-mcp'), { recursive: true })
  writeFileSync(manifestPath, JSON.stringify(manifest))
}

function runChecker() {
  return spawnSync(process.execPath, [checkerPath], {
    encoding: 'utf8',
    env: {
      ...process.env,
      COREC_DIR: corecRoot,
      TOOLS_CONTRACT_PATH: vendoredPath,
    },
  })
}

function runOfflineChecker(contract) {
  const offlineRoot = join(tempRoot, 'offline-project')
  const offlineCheckerPath = join(offlineRoot, 'scripts/check-tools-contract.mjs')
  const offlineContractPath = join(offlineRoot, 'src/features/assistant/tools.contract.json')
  mkdirSync(join(offlineRoot, 'scripts'), { recursive: true })
  mkdirSync(join(offlineRoot, 'src/features/assistant'), { recursive: true })
  writeFileSync(offlineCheckerPath, readFileSync(checkerPath))
  writeFileSync(offlineContractPath, JSON.stringify(contract))
  return spawnSync(process.execPath, [offlineCheckerPath, '--skip-if-missing'], {
    encoding: 'utf8',
    env: { ...process.env, COREC_DIR: '' },
  })
}

beforeEach(() => {
  canonical = JSON.parse(readFileSync(sourceContractPath, 'utf8'))
  tempRoot = mkdtempSync(join(tmpdir(), 'dashboard-tools-contract-'))
  corecRoot = join(tempRoot, 'CoreC')
  vendoredPath = join(tempRoot, 'tools.contract.json')
})

afterEach(() => {
  if (tempRoot) rmSync(tempRoot, { recursive: true, force: true })
})

describe('tools contract checker', () => {
  it('accepts the canonical vendored v2 contract', () => {
    writeContractPair(canonical)
    const result = runChecker()
    assert.equal(result.status, 0, result.stderr)
  })

  for (const [label, mutate] of [
    [
      'title',
      (contract) => {
        contract.tools.find((tool) => tool.name === 'get_stats').title += ' changed'
      },
    ],
    [
      'description',
      (contract) => {
        contract.tools.find((tool) => tool.name === 'get_stats').description += ' changed'
      },
    ],
    [
      'input schema',
      (contract) => {
        contract.tools.find((tool) => tool.name === 'get_stats').input_schema.properties.extra = {
          type: 'string',
        }
      },
    ],
    [
      'class',
      (contract) => {
        const tool = contract.tools.find((item) => item.name === 'validate_configs')
        tool.class = 'write'
        tool.write = true
        tool.danger = 'high'
      },
    ],
    [
      'danger',
      (contract) => {
        contract.tools.find((tool) => tool.name === 'write_tag').danger = 'none'
      },
    ],
    [
      'REST method',
      (contract) => {
        contract.tools.find((tool) => tool.name === 'get_stats').rest.method = 'POST'
      },
    ],
    [
      'REST path',
      (contract) => {
        contract.tools.find((tool) => tool.name === 'get_stats').rest.path = '/different'
      },
    ],
  ]) {
    it(`detects canonical ${label} drift`, () => {
      const changed = structuredClone(canonical)
      mutate(changed)
      writeContractPair(canonical, changed)
      const result = runChecker()
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /vendored contract is stale|vendored tools differ/)
    })
  }

  it('detects digest drift', () => {
    const changed = structuredClone(canonical)
    changed.contract_sha256 = `sha256:${'0'.repeat(64)}`
    writeContractPair(canonical, changed)
    const result = runChecker()
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /vendored contract is stale/)
  })

  it('self-validates a vendored payload when the CoreC checkout is missing', () => {
    const intact = runOfflineChecker(canonical)
    assert.equal(intact.status, 0, intact.stderr)

    const tampered = structuredClone(canonical)
    tampered.tools.find((tool) => tool.name === 'get_stats').description += ' tampered'
    const changed = runOfflineChecker(tampered)
    assert.notEqual(changed.status, 0)
    assert.match(changed.stderr, /contract_sha256 does not match the stored tools payload/)
  })

  it('rejects malformed or missing safety metadata before comparing manifests', () => {
    const malformed = structuredClone(canonical)
    delete malformed.tools[0].danger
    writeContractPair(malformed)
    const result = runChecker()
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /invalid danger level/)
  })

  it('rejects a class/write disagreement', () => {
    const malformed = structuredClone(canonical)
    malformed.tools[0].class = malformed.tools[0].class === 'read' ? 'write' : 'read'
    writeContractPair(malformed)
    const result = runChecker()
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /write and class disagree/)
  })
})
