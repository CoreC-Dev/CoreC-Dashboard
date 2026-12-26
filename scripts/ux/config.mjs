import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Exercise the second station only. Replacing its file with a directory
// produces a deterministic save error even when the test runs as root.
export async function verifyConfig({ empty, headers, configPath }) {
  const request = (method, path, etag, body, conditions) =>
    fetch(`${empty}/configs${path}`, {
      method,
      headers: {
        ...headers,
        ...conditions,
        'content-type': 'application/json',
        ...(etag && { 'if-match': etag }),
      },
      body: body && JSON.stringify(body),
    })
  const revision = (response) => {
    const etag = response.headers.get('etag')
    assert.match(etag, /^".+"$/)
    return etag
  }
  const initial = revision(await request('GET', '/raw?source=1'))
  const backup = await request('POST', '/backups')
  assert.ok(backup.ok)
  const { name } = await backup.json()
  assert.ok(name)
  const patch = await request('PATCH', '', initial, { 'log-level': 'info' })
  assert.equal(patch.status, 204)
  assert.equal(patch.headers.get('x-config-persistence'), 'runtime-only')
  const changed = revision(patch)
  assert.notEqual(changed, initial)
  const backupUrl = `/backups/${encodeURIComponent(name)}`
  const preview = await request('GET', backupUrl)
  assert.ok(preview.ok)
  const digest = preview.headers.get('x-backup-sha256')
  assert.match(digest, /^[a-f0-9]{64}$/)
  const reviewed = { 'if-backup-sha256': digest }
  const restore = (etag) => request('POST', `${backupUrl}/restore?reviewed=1`, etag, null, reviewed)
  assert.equal((await restore(initial)).status, 412)
  assert.match(name, /^[0-9]+\.yaml$/)
  const file = join(dirname(configPath), 'backups', name)
  const original = readFileSync(file, 'utf8')
  assert.equal(await preview.text(), original)
  const replacement = original.replace('warn', 'info')
  assert.notEqual(original, replacement)
  writeFileSync(file, replacement)
  assert.equal((await restore(changed)).status, 412)
  writeFileSync(file, original)
  assert.equal(revision(await request('GET', '/raw?source=1')), changed)
  const cfg = JSON.parse(readFileSync(configPath, 'utf8'))
  cfg.global['log-level'] = 'debug'
  const payload = JSON.stringify(cfg)
  renameSync(configPath, `${configPath}.original`)
  mkdirSync(configPath)
  const failed = await request('PUT', '', changed, { payload })
  assert.equal(failed.status, 204)
  assert.equal(failed.headers.get('x-config-apply'), 'applied')
  assert.equal(failed.headers.get('x-config-persistence'), 'failed')
  const pending = revision(failed)
  assert.notEqual(pending, changed)
  rmdirSync(configPath)
  renameSync(`${configPath}.original`, configPath)
  assert.equal((await request('POST', '/persist', changed)).status, 412)
  const saved = await request('POST', '/persist', pending)
  assert.equal(saved.status, 204)
  assert.equal(revision(saved), pending)
  assert.equal(saved.headers.get('x-config-apply'), 'not-applied')
  assert.equal(saved.headers.get('x-config-persistence'), 'saved')
  assert.ok(readFileSync(configPath, 'utf8') === payload, 'save-only retry changed the document')
  assert.equal((await request('POST', '/persist', pending)).status, 409)
  const restored = await restore(pending)
  assert.equal(restored.status, 204)
  assert.equal(restored.headers.get('x-backup-sha256'), digest)
  assert.equal(readFileSync(configPath, 'utf8'), original)
  console.log(
    '✓ PATCH revision, stale or replaced backup, failed save, save-only retry and reviewed restore',
  )
}
