// A self-contained station on loopback. The only accepted Modbus operation
// is a holding-register read. Writes are refused or deliberately left unanswered.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as http } from 'node:http'
import { createServer as tcp } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const host = '127.0.0.1'
export async function until(probe, description) {
  const deadline = Date.now() + 15000
  do {
    if (await probe()) return
    await delay(75)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${description}`)
}

async function listen(server) {
  server.listen(0, host)
  await once(server, 'listening')
  return server.address().port
}

async function port() {
  const server = tcp()
  const value = await listen(server)
  await new Promise((resolve) => server.close(resolve))
  return value
}

function plc(state) {
  return tcp((socket) => {
    let buffer = Buffer.alloc(0)
    socket.on('error', () => socket.destroy())
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      while (buffer.length >= 8) {
        const length = 6 + buffer.readUInt16BE(4)
        if (length < 8 || length > 260) return socket.destroy()
        if (buffer.length < length) break
        const request = buffer.subarray(0, length)
        buffer = buffer.subarray(length)
        const read = length === 12 && request[7] === 3 && request.readUInt16BE(10) === 1
        const response = Buffer.alloc(read ? 11 : 9)
        request.copy(response, 0, 0, 8)
        response.writeUInt16BE(response.length - 6, 4)
        if (read) {
          response[8] = 2
          response.writeUInt16BE(state.value, 9)
        } else if (state.dropAck) {
          state.unanswered++
          continue
        } else {
          state.rejected++
          response[7] |= 0x80
          response[8] = 2
        }
        socket.write(response)
      }
    })
  })
}

export async function withStations({ core, dashboard }, run) {
  const temp = mkdtempSync(join(tmpdir(), 'corec-browser-'))
  const children = []
  const servers = []
  const secret = randomUUID()
  const headers = { Authorization: `Bearer ${secret}` }
  const points = [
    { value: 111, rejected: 0, unanswered: 0, dropAck: false },
    { value: 22, rejected: 0 },
  ]
  let deliveries = 0
  async function start(command, args, url) {
    const child = spawn(command, args, {
      cwd: temp,
      env: { ...process.env, DASHBOARD_HOST: host },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    children.push(child)
    let failure
    child.on('error', (err) => {
      failure = err
    })
    child.stderr.resume()
    await until(async () => {
      if (failure) throw failure
      if (child.exitCode !== null) throw new Error(`${command} exited: ${child.exitCode}`)
      return fetch(`${url}/healthz/ready`, { signal: AbortSignal.timeout(1500) }).then(
        (r) => r.ok,
        () => false,
      )
    }, url)
  }
  try {
    const sink = http((req, res) => {
      req.resume()
      deliveries++
      res.end('ok')
    })
    servers.push(sink, ...points.map(plc))
    const [sinkPort, first, second] = await Promise.all(servers.map(listen))
    const uiPort = await port()
    const ui = `http://${host}:${uiPort}`
    const drivers = [first, second].map((number, index) => ({
      name: index === 0 ? 'plc-a' : 'plc-b',
      type: 'modbus-tcp',
      settings: { host, port: number, 'slave-id': 1, timeout: '1s' },
      tags: [{ name: 'temp', address: '40001', type: 'uint16', interval: '250ms' }],
    }))
    const config = {
      drivers,
      rules: [{ name: 'high', match: 'value > 50', action: 'alert', priority: 1 }],
      transports: [
        {
          name: 'local',
          type: 'notify',
          settings: { channel: 'webhook', cooldown: '5m', url: `http://${host}:${sinkPort}/sink` },
        },
      ],
    }
    async function station(id, fields) {
      const listen = `${host}:${await port()}`
      const yaml = `${id}.yaml`
      writeFileSync(
        join(temp, yaml),
        JSON.stringify({
          global: { 'log-level': 'warn', api: { listen, secret, 'allowed-origins': [ui] } },
          ...fields,
        }),
      )
      const url = `http://${listen}`
      await start(core, ['-c', yaml], url)
      return url
    }
    const api = await station('plant', config)
    const empty = await station('other', {})
    await start(
      process.execPath,
      [join(dashboard, 'server.mjs'), String(uiPort), join(dashboard, 'dist'), api],
      ui,
    )
    await run({
      ui,
      api,
      empty,
      configPath: join(temp, 'other.yaml'),
      secret,
      headers,
      points,
      deliveries: () => deliveries,
    })
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
        const done = once(child, 'close')
        const timer = setTimeout(() => child.kill('SIGKILL'), 4000)
        child.kill('SIGTERM')
        await done.finally(() => clearTimeout(timer))
      }),
    )
    for (const server of servers) server.close()
    rmSync(temp, { recursive: true, force: true })
  }
}
