// Exercise the packaged Dashboard against throwaway local CoreC processes.
// Never use an operator's saved sessions, device addresses, or model endpoints.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { appPage, batch, draft, missingAck, motion, streams, write } from './browser.mjs'
import { verifyConfig } from './config.mjs'
import { consent, replay } from './consent.mjs'
import { until, withStations } from './stations.mjs'
import { checkTemplateFlows } from './templates.mjs'

const root = resolve(import.meta.dirname, '../..')
const workspace = mkdtempSync(join(tmpdir(), 'corec-journeys-'))
const core = join(workspace, 'corec')
const dashboard = process.env.DASHBOARD_ARCHIVE ? workspace : root

async function templates() {
  const vite = await createServer({
    root,
    configFile: false,
    resolve: { alias: { '@': join(root, 'src') } },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    const { CONFIG_TEMPLATES, DEFAULT_SAMPLE_YAML } = await vite.ssrLoadModule(
      '/src/lib/configTemplates.ts',
    )
    return [...CONFIG_TEMPLATES, { id: 'sample', yaml: DEFAULT_SAMPLE_YAML }]
  } finally {
    await vite.close()
  }
}

async function checkAPI({ api, headers, deliveries }, presets) {
  const post = async (path, body) =>
    fetch(api + path, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  for (const { id, yaml } of presets) {
    const res = await post('/configs/validate', { payload: yaml })
    const json = await res.json()
    assert.ok(res.ok && json.valid === true, `${id}: ${json.error || 'failed validation'}`)
  }
  const bad = await post('/configs/validate', {
    payload: `rules:\n  - {name: invalid, action: drop, match: 'ALL && driver == "plc"'}\n`,
  })
  assert.equal(bad.status, 400)
  for (const outcome of ['sent', 'suppressed']) {
    const res = await post('/transports/local/test')
    const result = await res.json()
    assert.equal(result.outcome, outcome)
    assert.equal(deliveries(), 1)
  }
  await until(
    async () => (await (await fetch(`${api}/alerts`, { headers })).json()).active_count === 1,
    'pre-existing active alert',
  )
  console.log(
    '✓ CoreC validated every template and sample, rejected malformed rule, confirmed one local webhook delivery and one suppression',
  )
}

try {
  if (process.env.DASHBOARD_ARCHIVE)
    execFileSync('tar', ['-xzf', resolve(process.env.DASHBOARD_ARCHIVE), '-C', workspace])
  execFileSync('go', ['build', '-o', core, './cmd/corec'], {
    cwd: resolve(process.env.COREC_DIR ?? join(root, '../CoreC')),
    stdio: 'inherit',
  })
  const presets = await templates()
  const count = checkTemplateFlows(presets)
  console.log(`✓ ${count} CoreC flows including S7 conversion, relay mirror and HTTP fallback`)
  await withStations({ core, dashboard }, async (services) => {
    await checkAPI(services, presets)
    await verifyConfig(services)
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN || undefined,
      channel: process.env.CHROME_BIN ? undefined : 'chrome',
      headless: true,
      args: ['--disable-gpu'],
    })
    try {
      for (const [mode, width, run] of [
        ['auto', 1440, motion],
        ['auto', 320, motion],
        ['auto', 1366, streams],
        ['direct', 390, streams],
        ['auto', 1366, write],
        ['auto', 1366, batch],
        ['auto', 1366, replay],
        ['auto', 1366, consent],
        ['auto', 1366, draft],
        ['auto', 1366, missingAck],
      ]) {
        const page = await appPage(browser, services, mode, width)
        const errors = []
        if (process.env.UX_DEBUG) {
          page.on('console', (msg) => {
            if (msg.type() === 'error' || msg.type() === 'warning')
              console.warn(
                'app',
                msg.text().replaceAll(services.secret, '[redacted]').slice(0, 320),
              )
          })
          page.on('requestfailed', (req) =>
            console.warn(
              'resource',
              req.resourceType(),
              new URL(req.url()).pathname,
              req.failure()?.errorText,
            ),
          )
        }
        page.on('pageerror', (e) => errors.push(e.stack ?? e.message))
        try {
          if (run === streams) await streams(page, mode, services.points)
          else await run(page, services)
          assert.deepEqual(errors, [])
          console.log(`✓ ${run.name} (${mode}, ${width}px)`)
        } catch (e) {
          if (process.env.UX_DEBUG)
            console.error(
              errors,
              (await page.locator('body').textContent())
                .replaceAll(services.secret, '[redacted]')
                .slice(-1400),
            )
          throw e
        } finally {
          await page.close()
        }
      }
    } finally {
      await browser.close()
    }
  })
} finally {
  rmSync(workspace, { force: true, recursive: true })
}
