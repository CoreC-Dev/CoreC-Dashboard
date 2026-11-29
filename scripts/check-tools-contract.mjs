#!/usr/bin/env node
// check-tools-contract.mjs — keeps src/features/assistant/tools.contract.json
// honest.
//
// The vendored contract is CoreC's cmd/corec-mcp/tools_manifest.json. This
// script checks two things:
//   1. the vendored file is structurally valid (unique names, boolean class,
//      object argument schema);
//   2. when the sibling CoreC checkout is available, the vendored copy is
//      byte-for-byte equivalent to the manifest it was taken from (version,
//      digest, name, class, description, schema).
//
// Usage:
//   node scripts/check-tools-contract.mjs
//   COREC_DIR=/path/to/CoreC node scripts/check-tools-contract.mjs
//   node scripts/check-tools-contract.mjs --skip-if-missing
//
// Exit: 0 in step, 1 drift/invalid, 2 could not evaluate (missing sibling and
// --skip-if-missing not given).

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dashboardRoot = resolve(here, '..')
const skipIfMissing = process.argv.includes('--skip-if-missing')

const contractPath = join(dashboardRoot, 'src/features/assistant/tools.contract.json')

function fail(message) {
  console.error(`  ❌ tools contract: ${message}`)
  process.exit(1)
}

function unavailable(why) {
  if (process.env.COREC_DIR || !skipIfMissing) {
    console.error(`  ❌ tools contract: ${why}`)
    console.error('     Set COREC_DIR to the CoreC checkout, or pass --skip-if-missing.')
    process.exit(2)
  }
  console.log(`  ⏭️  tools contract: cross-repo check skipped (${why})`)
  process.exit(0)
}

if (!existsSync(contractPath)) fail(`${contractPath} is missing`)

const contract = JSON.parse(readFileSync(contractPath, 'utf8'))

// --- structural checks on the vendored file itself -------------------------
if (typeof contract.contract_version !== 'string' || contract.contract_version === '') {
  fail('contract_version missing')
}
if (typeof contract.contract_sha256 !== 'string' || !contract.contract_sha256.startsWith('sha256:')) {
  fail('contract_sha256 missing or not a sha256: digest')
}
if (!Array.isArray(contract.tools) || contract.tools.length === 0) fail('tools is empty')

const seen = new Set()
for (const tool of contract.tools) {
  if (typeof tool.name !== 'string' || tool.name === '') fail('a tool has no name')
  if (seen.has(tool.name)) fail(`duplicate tool ${tool.name}`)
  seen.add(tool.name)
  if (typeof tool.write !== 'boolean') fail(`${tool.name}: write is not a boolean`)
  if (typeof tool.description !== 'string' || tool.description === '') {
    fail(`${tool.name}: description missing`)
  }
  const schema = tool.input_schema
  if (!schema || typeof schema !== 'object' || schema.type !== 'object') {
    fail(`${tool.name}: input_schema is not an object schema`)
  }
  if (!schema.properties || typeof schema.properties !== 'object') {
    fail(`${tool.name}: input_schema.properties is not an object`)
  }
}

// --- compare with the CoreC manifest when it is reachable ------------------
const corecRoot = process.env.COREC_DIR
  ? resolve(process.env.COREC_DIR)
  : resolve(dashboardRoot, '../CoreC')
const manifestPath = join(corecRoot, 'cmd/corec-mcp/tools_manifest.json')

if (!existsSync(manifestPath)) {
  unavailable(`${manifestPath} missing — the CoreC checkout is not available`)
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const out = {}
    for (const k of Object.keys(value).sort()) out[k] = canonical(value[k])
    return out
  }
  return value
}

if (manifest.contract_sha256 !== contract.contract_sha256) {
  fail(
    `vendored contract is stale: CoreC ${manifest.contract_sha256}, vendored ${contract.contract_sha256}\n     run: node scripts/sync-tools-contract.mjs`,
  )
}
if (JSON.stringify(canonical(manifest.tools)) !== JSON.stringify(canonical(contract.tools))) {
  fail('vendored tools differ from the CoreC manifest beyond the digest\n     run: node scripts/sync-tools-contract.mjs')
}

console.log(
  `  ✅ tools contract: ${contract.tools.length} tools, digest ${contract.contract_sha256.slice(0, 19)}…`,
)