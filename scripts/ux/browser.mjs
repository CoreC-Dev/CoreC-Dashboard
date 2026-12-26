import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { until } from './stations.mjs'

const route = (page, path) => page.goto(`${page.site}/#/corec/plant/${path}`)
const button = (root, name) => root.getByRole('button', { name, exact: true })

export async function appPage(browser, services, mode, width = 1366) {
  const { ui, api, empty, secret } = services
  const page = await browser.newPage({
    viewport: { width, height: 800 },
    locale: 'en',
    reducedMotion: 'reduce',
  })
  page.site = ui
  page.setDefaultTimeout(10000)
  const allowed = new Set([ui, api, empty])
  await page.route('**/*', async (r) => {
    const req = r.request()
    const u = new URL(req.url())
    if (u.protocol === 'blob:') return r.continue()
    if (!allowed.has(u.origin)) return r.abort()
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(req.method()) &&
      !['/corec-proxy/write', '/write'].includes(u.pathname)
    )
      return r.abort()
    await r.continue()
  })
  await page.addInitScript(
    ({ api, empty, secret, mode, ui }) => {
      if (location.origin !== ui) return
      const instances = [
        ['plant', api],
        ['other', empty],
      ].map(([id, baseUrl], sortOrder) => ({
        id,
        name: `Station ${id}`,
        baseUrl,
        useProxy: mode,
        sortOrder,
        createdAt: new Date().toISOString(),
      }))
      localStorage.setItem('corec_instances', JSON.stringify(instances))
      sessionStorage.setItem(
        'corec_instance_secrets',
        JSON.stringify({ plant: secret, other: secret }),
      )
      localStorage.setItem('corec_locale', 'en')
    },
    { api, empty, secret, mode, ui },
  )
  return page
}

// Try a quick reversal as well as a settled close. The normal and reduced paths
// must both leave the next keystroke at the opener, not at the top of the page.
export async function motion(page) {
  const narrow = page.viewportSize().width < 768
  const reducedMotion = narrow ? 'reduce' : 'no-preference'
  await page.emulateMedia({ colorScheme: narrow ? 'dark' : 'light', reducedMotion })
  await page.addInitScript(() => {
    window.surfaceMotion = []
    for (const type of ['animationstart', 'transitionrun']) {
      document.addEventListener(type, (event) => {
        if (event.target.matches('[role="dialog"]'))
          window.surfaceMotion.push(event.animationName || event.propertyName)
      })
    }
  })
  await page.goto(`${page.site}/#/`)
  const add = button(page, 'Add New CoreC').first()
  const dialog = page.getByRole('dialog')
  await add.focus()
  for (const settle of [false, true]) {
    await page.keyboard.press('Enter')
    await dialog.locator('input:focus').first().waitFor()
    if (settle) {
      await dialog.evaluate(async (el) => {
        await new Promise(requestAnimationFrame)
        await Promise.allSettled(el.getAnimations().map((a) => a.finished))
      })
    }
    const overflow = await dialog.evaluate((el) =>
      Math.max(el.scrollWidth - el.clientWidth, document.documentElement.scrollWidth - innerWidth),
    )
    assert.equal(overflow, 0, 'dialog or viewport overflows')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    await until(() => add.evaluate((el) => el === document.activeElement), 'restore opener')
  }
  const motion = await page.evaluate(() => window.surfaceMotion)
  if (reducedMotion === 'reduce') {
    assert.ok(
      !motion.some((p) => ['scale', 'translate', 'transform', 'surface-retire'].includes(p)),
    )
  } else {
    assert.ok(motion.includes('surface-retire'), 'surface removed before exit')
  }
}

// A 101 alone does not mean Chromium accepted the protocol, nor does a
// static REST snapshot prove that the stream has produced any frames.
export async function streams(page, mode, points) {
  const paths = new Set()
  let received = false
  page.on('websocket', (ws) => {
    const url = new URL(ws.url())
    const target = url.searchParams.get('target')
    const path = new URL(target ?? ws.url()).pathname
    ws.on('framereceived', ({ payload }) => {
      if (path === '/tags/stream' && JSON.parse(payload).value === 222) received = true
    })
  })
  const session = await page.context().newCDPSession(page)
  await session.send('Network.enable')
  const sockets = new Map()
  session.on('Network.webSocketCreated', ({ requestId, url }) => {
    const target = new URL(url).searchParams.get('target')
    const expected = mode === 'auto' ? !!target : !target
    if (expected) sockets.set(requestId, new URL(target ?? url).pathname)
  })
  session.on('Network.webSocketHandshakeResponseReceived', ({ requestId, response }) => {
    const protocol = Object.entries(response.headers).find(
      ([k]) => k.toLowerCase() === 'sec-websocket-protocol',
    )?.[1]
    if (response.status === 101 && protocol === 'corec.v1') paths.add(sockets.get(requestId))
  })
  const alerts = page.locator('main')
  await route(page, 'monitor/alerts')
  await alerts.getByText('plc-a', { exact: false }).first().waitFor()
  if (mode === 'auto') {
    points[1].value = 222
    await alerts.getByText('plc-b', { exact: false }).first().waitFor()
  }
  await route(page, 'monitor/tags')
  await until(
    () => ['/logs', '/tags/stream', '/alerts/stream'].every((path) => paths.has(path)) && received,
    `${mode}: three public handshakes and a point frame`,
  )
  for (const value of ['111', '222']) {
    const reading = page.getByText(value, { exact: true }).first()
    await reading.waitFor()
    assert.ok(
      await reading.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return (
          rect.width > 0 &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          el.scrollWidth <= el.clientWidth + 1
        )
      }),
      `clipped ${value}`,
    )
  }
}

export async function draft(page) {
  const editor = page.locator('.monaco-editor .view-lines').first()
  async function reopen() {
    await route(page, 'admin/config')
    await button(page, 'YAML Code').click()
    await editor.waitFor()
  }
  await reopen()
  await editor.click()
  await page.keyboard.press('Control+Home')
  const marker = 'unsaved-raw-comment'
  await page.keyboard.insertText(`# ${marker}`)
  await page.keyboard.press('Enter')
  await until(async () => (await editor.textContent()).includes(marker), 'typed draft')
  const download = page.waitForEvent('download')
  await button(page, 'Download the current view’s draft as YAML (may contain secrets)').click()
  assert.ok(readFileSync(await (await download).path(), 'utf8').includes(marker))
  await route(page, 'admin/rules')
  await page.locator('main h1').first().waitFor()
  await reopen()
  await until(async () => (await editor.textContent()).includes(marker), 'restored draft')
}

async function fill(page, i, value) {
  const form = page.locator('main form').first()
  await form.locator('select').nth(i).selectOption('plc-a')
  await form
    .locator('input')
    .nth(2 * i)
    .fill('temp')
  await form
    .locator('input')
    .nth(2 * i + 1)
    .fill(value)
}

export async function write(page, { api, headers, points }) {
  await route(page, 'admin/write')
  await fill(page, 0, '100')
  await page.locator('main form button[type=submit]').click()
  const prompt = page.getByRole('alertdialog')
  await prompt.waitFor()
  assert.match(await prompt.textContent(), /Station plant/)
  assert.ok(await button(prompt, 'Cancel').evaluate((el) => document.activeElement === el))
  assert.equal(points[0].rejected, 0)
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/write') && r.request().method() === 'POST',
  )
  await button(prompt, 'Confirm Write').click()
  const result = await (await response).json()
  assert.equal(result.success, false)
  assert.ok(result.request_id)
  assert.ok(points[0].rejected > 0)
  const history = await (
    await fetch(`${api}/write/history?request_id=${encodeURIComponent(result.request_id)}`, {
      headers,
    })
  ).json()
  assert.equal(history.count, 1)
  assert.equal(history.writes[0].success, false)
  await page
    .locator('main')
    .getByText(/0 confirmed · 1 refused · 0 unknown/)
    .first()
    .waitFor()
  assert.equal(await page.locator('main form input').last().inputValue(), '100')
}

export async function missingAck(page, { api, headers, points }) {
  const requests = []
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/write')) requests.push(req.postDataJSON())
  })
  await route(page, 'admin/write')
  await button(page, 'Batch Write').click()
  await button(page, 'Add Row').click()
  await fill(page, 0, '88')
  await fill(page, 1, '89')
  await button(page, 'Submit Batch').click()
  const dialog = page.getByRole('alertdialog')
  await dialog.waitFor()
  points[0].dropAck = true
  try {
    await button(dialog, 'Write All').click()
    await page
      .locator('main')
      .getByText(/0 confirmed · 0 refused · 1 unknown · 1 not sent/)
      .first()
      .waitFor()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].value, 88)
    assert.equal(points[0].unanswered, 1)
    const history = await (
      await fetch(`${api}/write/history?request_id=${encodeURIComponent(requests[0].request_id)}`, {
        headers,
      })
    ).json()
    assert.equal(history.count, 1)
    assert.equal(history.writes[0].outcome_unknown, true)
  } finally {
    points[0].dropAck = false
  }
}

export async function batch(page, { ui, api }) {
  const targets = []
  const release = Promise.withResolvers()
  await page.route('**/corec-proxy/write', async (r) => {
    targets.push(r.request().headers()['x-corec-target'])
    await release.promise
    await r.fulfill({ json: { success: true, request_id: r.request().postDataJSON().request_id } })
  })
  try {
    await route(page, 'admin/write')
    await button(page, 'Batch Write').click()
    await button(page, 'Add Row').click()
    await fill(page, 0, '99')
    await fill(page, 1, '98')
    await button(page, 'Submit Batch').click()
    const dialog = page.getByRole('alertdialog')
    await dialog.waitFor()
    assert.equal(targets.length, 0)
    await button(dialog, 'Write All').click()
    await until(() => targets.length > 0, 'first write')
    await page.goto(`${ui}/#/corec/other/monitor/dashboard`)
    await page.getByText('Station other', { exact: false }).first().waitFor()
  } finally {
    release.resolve()
  }
  await page.goBack()
  await page.getByText('Station plant', { exact: false }).first().waitFor()
  await delay(750)
  assert.deepEqual(targets, [api])
}
