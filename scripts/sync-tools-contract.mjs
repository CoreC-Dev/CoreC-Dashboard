#!/usr/bin/env node
// sync-tools-contract.mjs — refresh the vendored tool contract from CoreC.
//
// Copies CoreC's cmd/corec-mcp/tools_manifest.json to
// src/features/assistant/tools.contract.json verbatim. Run this after a CoreC
// release/contract change, then commit the result; do not hand-edit the
// vendored file.
//
// Usage:
//   node scripts/sync-tools-contract.mjs
//   COREC_DIR=/path/to/CoreC node scripts/sync-tools-contract.mjs
//
// Exit: 0 synced, 2 the CoreC manifest is not available.

import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const dashboardRoot = resolve(here, '..')
const corecRoot = process.env.COREC_DIR
  ? resolve(process.env.COREC_DIR)
  : resolve(dashboardRoot, '../CoreC')

const manifestPath = join(corecRoot, 'cmd/corec-mcp/tools_manifest.json')
const contractPath = join(dashboardRoot, 'src/features/assistant/tools.contract.json')

if (!existsSync(manifestPath)) {
  console.error(`  ❌ tools contract: ${manifestPath} is not readable`)
  console.error('     Set COREC_DIR to a CoreC checkout and retry.')
  process.exit(2)
}

// Parse before copying: a truncated manifest must not replace a good copy.
let manifest
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
} catch (err) {
  console.error(`  ❌ tools contract: ${manifestPath} is not valid JSON: ${err.message}`)
  process.exit(2)
}
if (!Array.isArray(manifest.tools) || typeof manifest.contract_sha256 !== 'string') {
  console.error(`  ❌ tools contract: ${manifestPath} is not a tools manifest`)
  process.exit(2)
}

copyFileSync(manifestPath, contractPath)
console.log(
  `  ✅ tools contract synced: ${manifest.tools.length} tools, digest ${manifest.contract_sha256.slice(0, 19)}…`,
)
