import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

// Reuse the exact YAML sent to preflight, including the generated editor sample.
export function checkTemplateFlows(templates) {
  const inputs = templates.map(({ id, yaml }) => ({ id, yaml }))
  const result = spawnSync(
    'go',
    ['test', '-count=1', '-v', '-run', '^TestDashboardTemplateFlows$', './e2e'],
    {
      cwd: process.env.COREC_DIR ?? resolve(import.meta.dirname, '../../../CoreC'),
      env: { ...process.env, COREC_DASHBOARD_TEMPLATES: JSON.stringify(inputs) },
      encoding: 'utf8',
    },
  )
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  // Go also exits successfully when the selected test is missing or skipped.
  assert.match(
    result.stdout,
    /^--- PASS: TestDashboardTemplateFlows /m,
    'CoreC template flow test did not run',
  )
  return inputs.length
}
