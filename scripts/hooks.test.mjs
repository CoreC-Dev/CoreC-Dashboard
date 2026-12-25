import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import test from 'node:test'

const hooks = resolve(import.meta.dirname, '../.husky')
const options = { skip: process.platform === 'win32' }

test('commit-msg checks the subject, never a later line', options, (t) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dashboard-hooks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = resolve(dir, 'COMMIT_EDITMSG')
  for (const [message, expected] of [
    ['feat(api)!: change output\n\nBody', 0],
    ['fix: restore coverage', 0],
    ['invalid\n\nfix: valid body', 1],
    ['fix:  ', 1],
    ['\nfeat: hidden', 1],
  ]) {
    writeFileSync(file, message)
    const result = spawnSync('sh', [resolve(hooks, 'commit-msg'), file])
    assert.equal(result.status, expected, message)
  }
})

test('pre-commit propagates failure from the shared lint entry point', options, (t) => {
  const dir = mkdtempSync(resolve(tmpdir(), 'dashboard-hooks-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(resolve(dir, 'npm'), '#!/bin/sh\n[ "$*" = "run lint:all" ] || exit 1\nexit 17\n', {
    mode: 0o755,
  })
  const result = spawnSync('sh', [resolve(hooks, 'pre-commit')], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  })
  assert.equal(result.status, 17)
})
