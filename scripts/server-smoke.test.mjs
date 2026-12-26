// Run: node --test scripts/server-smoke.test.mjs (requires openssl).
import { strict as assert } from 'node:assert'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer as httpServer } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { createServer as netServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import test from 'node:test'

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = netServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolvePort(port))
    })
    probe.on('error', reject)
  })
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'corec-server-smoke-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function startServer(t, { dist, target, vite = false, ca }) {
  const port = String(await freePort())
  const args = vite
    ? [
        'node_modules/vite/bin/vite.js',
        dist,
        '--config',
        'vite.config.ts',
        '--host',
        '127.0.0.1',
        '--port',
        port,
        '--strictPort',
      ]
    : ['server.mjs', port, dist, target]
  const env = { ...process.env, COREC_TARGET: target, DASHBOARD_HOST: '127.0.0.1' }
  if (ca) env.NODE_EXTRA_CA_CERTS = ca
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill()
    await exited
  })
  const base = `http://127.0.0.1:${port}`
  const output = []
  child.stdout.on('data', (c) => output.push(c.toString()))
  child.stderr.on('data', (c) => output.push(c.toString()))
  // Wait until the server answers on the port (listen + ready).
  const deadline = Date.now() + 10_000
  for (;;) {
    try {
      const resp = await fetch(base + (vite ? '/@vite/client' : '/asset.txt'))
      await resp.body?.cancel()
      if (resp.status === 200) return base
    } catch {
      /* not up yet */
    }
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error(`server did not become ready; output: ${output.join('')}`)
    }
    await new Promise((r) => setTimeout(r, 50))
  }
}

test('serves the SPA and static assets, reports an unreachable upstream', async (t) => {
  const dist = await tempDir(t)
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>ok</title>')
  await writeFile(join(dist, 'asset.txt'), 'hello-static')
  const base = await startServer(t, { dist, target: `http://127.0.0.1:${await freePort()}` })

  const asset = await fetch(`${base}/asset.txt`)
  assert.equal(asset.status, 200)
  assert.equal(await asset.text(), 'hello-static')

  // SPA history-fallback: an unknown client route serves index.html.
  const spa = await fetch(`${base}/some/client/route`)
  assert.equal(spa.status, 200)
  assert.equal(spa.headers.get('x-frame-options'), 'DENY')
  assert.equal(spa.headers.get('content-security-policy'), "frame-ancestors 'none'")
  assert.ok((await spa.text()).includes('<!doctype html>'))

  // Proxy prefix reaches the (nonexistent) upstream → 502, NOT a static
  // fallback: proves the proxy branch is taken for /corec-api/*.
  const proxied = await fetch(`${base}/corec-api/healthz/live`)
  assert.ok([502, 504, 500].includes(proxied.status), `expected proxy error, got ${proxied.status}`)

  // Path traversal is rejected (safeStaticPath): encoded ../ is rejected
  // with 403 and never resolves outside dist.
  const traversal = await fetch(`${base}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`)
  // 404/400 are acceptable rejections too.
  assert.ok([403, 404, 400].includes(traversal.status), `traversal status ${traversal.status}`)
  const body = await traversal.text()
  assert.ok(!body.includes('root:'), 'traversal must not serve system files')
})

test('reports local readiness without conflating it with upstream availability', async (t) => {
  const dist = await tempDir(t)
  await writeFile(join(dist, 'asset.txt'), 'startup sentinel')
  const base = await startServer(t, { dist, target: `http://127.0.0.1:${await freePort()}` })
  const index = join(dist, 'index.html')
  for (const [contents, status] of [
    [null, 503],
    ['', 503],
    ['<!doctype html><title>ready</title>', 200],
    [null, 503],
  ]) {
    if (contents === null) await rm(index, { force: true })
    else await writeFile(index, contents)
    const response = await fetch(`${base}/healthz/ready?probe=local`)
    assert.equal(response.status, status)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal((await response.json()).status, status === 200 ? 'ready' : 'not_ready')
  }
})

async function testCertificate(t) {
  const dir = await tempDir(t)
  const key = join(dir, 'key.pem')
  const cert = join(dir, 'cert.pem')
  const args = [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    key,
    '-out',
    cert,
  ]
  execFileSync('openssl', args, { stdio: 'pipe' })
  return { ca: cert, tls: { key: await readFile(key), cert: await readFile(cert) } }
}

async function startUpstream(t, tls) {
  const server = tls ? httpsServer(tls) : httpServer()
  server.on('request', async (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"revision-2"' })
    const body = await text(req)
    res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers, body }))
  })
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: corec.v1\r\n\r\n`,
    )
    // Respond to the client's first frame with a text frame ("ok") and close.
    socket.once('data', () => socket.end(Buffer.from([0x81, 2, 0x6f, 0x6b, 0x88, 0])))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const target = `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}`
  return { server, target }
}

async function checkConfig(base, target, dynamic) {
  const prefix = dynamic ? '/corec-proxy' : '/corec-api'
  const headers = { 'If-Match': '"revision-1"' }
  if (dynamic) headers['X-CoreC-Target'] = target
  const response = await fetch(`${base}${prefix}/configs?persist=true`, {
    method: 'PUT',
    headers,
    body: 'enabled: true',
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('etag'), '"revision-2"')
  const received = await response.json()
  assert.equal(received.url, '/configs?persist=true')
  assert.equal(received.method, 'PUT')
  assert.equal(received.body, 'enabled: true')
  assert.equal(received.headers.host, new URL(target).host)
  assert.equal(received.headers['if-match'], '"revision-1"')
  assert.equal(received.headers['x-corec-target'], undefined)
}

function exchangeFrame(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, ['corec.v1', 'token.smoke'])
    ws.onopen = () => ws.send('ready')
    ws.onmessage = (event) => resolve({ protocol: ws.protocol, data: event.data })
    ws.onerror = (event) => reject(event.error)
    ws.onclose = () => reject(new Error('WebSocket closed before the first frame'))
  })
}

async function checkStream(base, { server, target }, dynamic) {
  const url = new URL(dynamic ? '/corec-ws' : '/corec-api/tags/stream', base)
  url.protocol = 'ws:'
  if (dynamic) {
    const stream = `${target.replace('http', 'ws')}/tags/stream?driver=A&interval=1`
    url.searchParams.set('target', stream)
  } else {
    url.searchParams.set('driver', 'A')
  }
  url.searchParams.set('interval', '250')
  url.searchParams.append('tag', 'a+b')
  url.searchParams.append('tag', 'c&d')
  const upgrade = once(server, 'upgrade')
  assert.deepEqual(await exchangeFrame(url), { protocol: 'corec.v1', data: 'ok' })
  const [req] = await upgrade
  assert.equal(req.url, '/tags/stream?driver=A&interval=250&tag=a%2Bb&tag=c%26d')
  assert.equal(req.headers.host, new URL(target).host)
  assert.deepEqual(req.headers['sec-websocket-protocol'].split(/,\s*/), ['corec.v1', 'token.smoke'])
}

test('loopback reverse proxies', async (t) => {
  const dist = await tempDir(t)
  await writeFile(join(dist, 'asset.txt'), 'ready')
  const { ca, tls } = await testCertificate(t)
  const plain = await startUpstream(t)
  const secure = await startUpstream(t, tls)
  for (const vite of [false, true]) {
    for (const upstream of [plain, secure]) {
      const trusted = upstream === secure
      const name = `${vite ? 'Vite' : 'server.mjs'} ${trusted ? 'HTTPS/WSS' : 'HTTP/WS'}`
      await t.test(name, { timeout: 20_000 }, async (t) => {
        const base = await startServer(t, {
          dist,
          target: upstream.target,
          vite,
          ca: trusted ? ca : undefined,
        })
        const probe = await fetch(`${base}/corec-proxy/`, { method: 'HEAD' })
        assert.equal(probe.status, 204)
        assert.equal(probe.headers.get('cache-control'), 'no-store')
        assert.equal((await fetch(`${base}/corec-proxy/configs`)).status, 400)
        for (const dynamic of [false, true]) {
          await checkConfig(base, upstream.target, dynamic)
          await checkStream(base, upstream, dynamic)
        }
        if (!trusted) {
          const rejected = await fetch(`${base}/corec-proxy/configs`, {
            headers: { 'X-CoreC-Target': secure.target },
          })
          assert.equal(rejected.status, 502)
          const url = new URL('/corec-ws', base)
          url.protocol = 'ws:'
          url.searchParams.set('target', `${secure.target.replace('https', 'wss')}/tags/stream`)
          await assert.rejects(exchangeFrame(url))
        }
      })
    }
  }
})
