#!/usr/bin/env node
// check-tools-contract.mjs — keeps src/features/assistant/tools.contract.json
// honest.
//
// The vendored contract is CoreC's cmd/corec-mcp/tools_manifest.json. This
// script checks two things:
//   1. the vendored file is structurally valid (unique names, consistent
//      class/write, bounded danger vocabulary, REST mapping and object schema);
//   2. when the sibling CoreC checkout is available, the vendored copy is
//      structurally equivalent to the canonical manifest (version, digest,
//      title, description, schema, class, write, danger and REST mapping).
//
// Usage:
//   node scripts/check-tools-contract.mjs
//   COREC_DIR=/path/to/CoreC node scripts/check-tools-contract.mjs
//   node scripts/check-tools-contract.mjs --skip-if-missing
//
// Exit: 0 in step, 1 drift/invalid, 2 could not evaluate (missing sibling and
// --skip-if-missing not given).

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dashboardRoot = resolve(here, '..')
const skipIfMissing = process.argv.includes('--skip-if-missing')

const contractPath = process.env.TOOLS_CONTRACT_PATH
  ? resolve(process.env.TOOLS_CONTRACT_PATH)
  : join(dashboardRoot, 'src/features/assistant/tools.contract.json')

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
if (contract.contract_version !== '2') fail('contract_version must be 2')
if (
  typeof contract.contract_sha256 !== 'string' ||
  !/^sha256:[0-9a-f]{64}$/.test(contract.contract_sha256)
) {
  fail('contract_sha256 missing or not a sha256: digest')
}
if (!Array.isArray(contract.tools) || contract.tools.length === 0) fail('tools is empty')

const seen = new Set()
for (const tool of contract.tools) {
  if (typeof tool.name !== 'string' || tool.name === '') fail('a tool has no name')
  if (seen.has(tool.name)) fail(`duplicate tool ${tool.name}`)
  seen.add(tool.name)
  if (typeof tool.title !== 'string' || tool.title === '') fail(`${tool.name}: title missing`)
  if (typeof tool.write !== 'boolean') fail(`${tool.name}: write is not a boolean`)
  if (tool.class !== 'read' && tool.class !== 'write')
    fail(`${tool.name}: class must be read or write`)
  if (tool.write !== (tool.class === 'write')) fail(`${tool.name}: write and class disagree`)
  if (!['none', 'medium', 'high'].includes(tool.danger)) fail(`${tool.name}: invalid danger level`)
  if (!tool.rest || !['GET', 'POST'].includes(tool.rest.method))
    fail(`${tool.name}: invalid REST method`)
  if (
    typeof tool.rest.path !== 'string' ||
    !tool.rest.path.startsWith('/') ||
    tool.rest.path.includes('?')
  ) {
    fail(`${tool.name}: REST path must be an endpoint path without a query string`)
  }
  if (typeof tool.description !== 'string' || tool.description === '') {
    fail(`${tool.name}: description missing`)
  }
  const schema = tool.input_schema
  if (!schema || typeof schema !== 'object' || schema.type !== 'object') {
    fail(`${tool.name}: input_schema is not an object schema`)
  }
  if (
    !schema.properties ||
    typeof schema.properties !== 'object' ||
    Array.isArray(schema.properties)
  ) {
    fail(`${tool.name}: input_schema.properties is not an object`)
  }
}

function goJSONString(value) {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (character) =>
      ({
        '<': '\\u003c',
        '>': '\\u003e',
        '&': '\\u0026',
        '\u2028': '\\u2028',
        '\u2029': '\\u2029',
      })[character],
  )
}

function canonicalMapJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalMapJson).join(',')}]`
  if (value && typeof value === 'object') {
    const members = Object.keys(value)
      .sort()
      .map((key) => `${goJSONString(key)}:${canonicalMapJson(value[key])}`)
    return `{${members.join(',')}}`
  }
  return typeof value === 'string' ? goJSONString(value) : JSON.stringify(value)
}

function canonicalToolJson(tool) {
  return `{"name":${goJSONString(tool.name)},"title":${goJSONString(tool.title)},"description":${goJSONString(tool.description)},"input_schema":${canonicalMapJson(tool.input_schema)},"class":${goJSONString(tool.class)},"write":${JSON.stringify(tool.write)},"danger":${goJSONString(tool.danger)},"rest":{"method":${goJSONString(tool.rest.method)},"path":${goJSONString(tool.rest.path)}}}`
}

const canonicalTools = [...contract.tools].sort((a, b) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
)
const computedDigest = `sha256:${createHash('sha256')
  .update(`[${canonicalTools.map(canonicalToolJson).join(',')}]`)
  .digest('hex')}`
if (contract.contract_sha256 !== computedDigest) {
  fail(
    `contract_sha256 does not match the stored tools payload: stored ${contract.contract_sha256}, computed ${computedDigest}`,
  )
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
  fail(
    'vendored tools differ from the CoreC manifest beyond the digest\n     run: node scripts/sync-tools-contract.mjs',
  )
}

console.log(
  `  ✅ tools contract: ${contract.tools.length} tools, digest ${contract.contract_sha256.slice(0, 19)}…`,
)
