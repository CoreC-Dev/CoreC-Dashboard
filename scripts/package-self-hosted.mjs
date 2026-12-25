// Package the already tested Vite output. No rebuild and no runtime npm dependencies.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const root = resolve(import.meta.dirname, '..')
process.chdir(root)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const revision = git('rev-parse', 'HEAD') + (git('status', '--porcelain') ? '-dirty' : '')
const name = `corec-dashboard-${revision}.tar.gz`

async function verify(dir) {
  const child = spawn(process.execPath, ['server.mjs', '0', 'dist'], {
    cwd: dir,
    env: { ...process.env, DASHBOARD_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exited = once(child, 'exit')
  const timeout = setTimeout(() => child.kill('SIGKILL'), 15000)
  try {
    const lines = createInterface({ input: child.stdout })
    const { value } = await lines[Symbol.asyncIterator]().next()
    const base = value?.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    assert.ok(base, 'packaged server failed to listen')
    async function get(path) {
      const response = await fetch(new URL(path, base), { signal: AbortSignal.timeout(3000) })
      assert.equal(response.status, 200, path)
      return response
    }
    assert.deepEqual(await (await get('/healthz/ready')).json(), { status: 'ready', revision })
    const html = await (await get('/')).text()
    assert.equal(html, await readFile('dist/index.html', 'utf8'))
    const assets = [...html.matchAll(/(?:src|href)="(\.?\/assets\/[^"?]+\.(?:css|js))"/g)].map(
      (match) => match[1],
    )
    assert.ok(
      assets.some((path) => path.endsWith('.js')),
      'missing entry script',
    )
    assert.ok(
      assets.some((path) => path.endsWith('.css')),
      'missing stylesheet',
    )
    for (const asset of [...new Set(assets), '/monaco/min/vs/loader.js']) {
      const response = await get(asset)
      assert.match(response.headers.get('content-type'), /javascript|text\/css/)
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.ok(bytes.length > 0, asset)
      assert.deepEqual(bytes, await readFile(join('dist', asset)), asset)
    }
  } finally {
    child.kill()
    await exited
    clearTimeout(timeout)
  }
}

const staging = await mkdtemp(join(tmpdir(), 'corec-dashboard-'))
const output = resolve('release')
await mkdir(output, { recursive: true })
const archive = join(output, name)
const temp = `${archive}.${process.pid}.tmp`
try {
  await writeFile(join(staging, 'REVISION'), `${revision}\n`)
  execFileSync('tar', ['-czf', temp, 'server.mjs', 'dist', 'LICENSE', '-C', staging, 'REVISION'])
  await rm(join(staging, 'REVISION'))
  execFileSync('tar', ['-xzf', temp, '-C', staging])
  await verify(staging)
  const digest = createHash('sha256')
    .update(await readFile(temp))
    .digest('hex')
  await rename(temp, archive)
  await writeFile(`${archive}.sha256`, `${digest}  ${name}\n`)
  console.log(`Verified ${archive}`)
} finally {
  await rm(temp, { force: true })
  await rm(staging, { recursive: true, force: true })
}
