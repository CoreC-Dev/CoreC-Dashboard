import assert from 'node:assert/strict'
import { until } from './stations.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const isWrite = (url) => ['/write', '/corec-proxy/write'].includes(url.pathname)

export async function consent(page, { ui, api }) {
  const origin = 'https://assistant.invalid'
  const provider = { name: 'offline', baseUrl: `${origin}/v1`, model: 'local-test' }
  const calls = []
  await page.route(isWrite, (route) => route.abort())
  await page.route(`${origin}/**`, (route) => {
    const request = route.request()
    if (request.method() !== 'OPTIONS') calls.push(request)
    return route.fulfill({
      headers: {
        'access-control-allow-origin': ui,
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'POST',
      },
      contentType: 'text/event-stream',
      body: 'data: {"choices":[{"delta":{"content":"Offline reply"}}]}\n\ndata: [DONE]\n\n',
    })
  })
  await page.addInitScript(
    ({ ui, provider }) => {
      if (location.origin !== ui) return
      localStorage.setItem('corec_ai_providers', JSON.stringify([provider]))
      localStorage.setItem('corec_ai_selected', provider.name)
    },
    { ui, provider },
  )
  await page.goto(`${ui}/#/corec/plant/monitor/tags`)
  await button(page, 'Open AI assistant').click()
  const panel = page.getByRole('dialog', { name: 'AI Assistant' })
  const input = panel.getByRole('textbox')
  const approve = button(panel, 'Send once')
  const cancelled = 'cancelled-A-选词'
  const approved = 'approved-B-only'
  await input.fill(cancelled)
  for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', ...ime })
    assert.equal(await approve.isVisible(), false, 'IME Enter opened consent')
    assert.equal(await input.isEnabled(), true)
    assert.equal(await input.inputValue(), cancelled)
    assert.equal(calls.length, 0, 'IME Enter sent a request')
  }
  await input.press('Enter')
  await approve.waitFor()
  assert.equal(calls.length, 0, 'sent before consent')
  await button(panel, 'Cancel send').click()
  await button(panel, 'Send').waitFor()
  assert.equal(await input.inputValue(), cancelled, 'cancel lost the draft')
  assert.equal(calls.length, 0, 'sent on cancel')

  await input.fill(approved)
  await button(panel, 'Send').click()
  await approve.waitFor()
  const preview = await panel.textContent()
  assert.ok(preview.includes(origin) && preview.includes(api))
  assert.equal(calls.length, 0, 'sent before approval')
  await approve.click()
  await panel.getByText('Offline reply', { exact: true }).waitFor()
  assert.equal(calls.length, 1)
  const [request] = calls
  assert.equal(request.method(), 'POST')
  assert.equal(request.url(), `${provider.baseUrl}/chat/completions`)
  const body = request.postDataJSON()
  assert.equal(body.model, provider.model)
  assert.ok(!JSON.stringify(body).includes(cancelled), 'cancelled text leaked into the model body')
  assert.deepEqual(
    body.messages.filter((message) => message.role === 'user'),
    [{ role: 'user', content: approved }],
  )
}

export async function replay(page, { ui, api }) {
  const command = { driver: 'plc-a', tag: 'temp', value: 120, type: 'uint16', raw: true }
  const entry = {
    command: { ...command, source: 'command', request_id: 'original' },
    error: 'Synthetic failure',
    attempts: 1,
    failed_at: new Date().toISOString(),
  }
  const writes = []
  await page.route(`${ui}/corec-proxy/write/failed*`, (route) =>
    route.fulfill({ json: { failed_writes: [entry], count: 1 } }),
  )
  // Trap direct writes as well as proxy writes, even if routing regresses.
  await page.route(isWrite, (route) => {
    const request = route.request()
    writes.push(request)
    return route.fulfill({
      json: { success: true, request_id: request.postDataJSON()?.request_id },
    })
  })
  const ids = new Set([entry.command.request_id])
  for (const [path, heading] of [
    ['monitor/alerts', 'Alerts & Events'],
    ['admin/write', 'Field Control & Dead Letter Queue'],
  ]) {
    const before = writes.length
    await page.goto(`${ui}/#/corec/plant/${path}`)
    await page.getByRole('heading', { name: heading, exact: true }).waitFor()
    const row = page.getByRole('listitem').filter({ hasText: entry.error })
    const dialog = page.getByRole('alertdialog')
    const open = async () => {
      await button(row, 'Replay Command').click()
      await dialog.waitFor()
      const preview = await dialog.textContent()
      assert.ok(preview.includes('plant') && preview.includes(api), path)
      assert.ok(preview.includes(entry.error), path)
      assert.ok(preview.includes('[plc-a] temp = 120 (uint16)'), path)
      assert.ok(preview.includes('Driver + tag (no device selection) · 40001'), path)
      assert.match(preview, /Target Value: 120 · Raw device value/)
      assert.match(preview, /Expected encoder input: 120\b/)
      assert.equal(writes.length, before, `${path}: sent before confirmation`)
    }
    await open()
    await button(dialog, 'Cancel').click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(writes.length, before, `${path}: sent on cancel`)
    await open()
    await button(dialog, 'Confirm re-send').click()
    await until(() => writes.length > before, `${path} replay request`)
    const request = writes[before]
    assert.equal(request.method(), 'POST')
    assert.equal(request.url(), `${ui}/corec-proxy/write`)
    assert.equal(request.headers()['x-corec-target'], api)
    const { request_id, write_revision, ...sent } = request.postDataJSON()
    assert.match(write_revision, /^[\w.:-]{1,128}$/)
    assert.deepEqual(sent, command, path)
    assert.match(request_id, /^[\w.:-]{1,128}$/)
    assert.ok(!ids.has(request_id), `${path}: reused replay ID`)
    ids.add(request_id)
    await row.locator(`a[href*="request_id=${request_id}"]`).waitFor()
    await row.getByText(/Driver confirmed/).waitFor()
    assert.equal(writes.length, before + 1, `${path}: duplicate replay`)
  }
}
