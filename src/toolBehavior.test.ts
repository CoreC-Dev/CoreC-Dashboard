import { afterEach, expect, it, vi } from 'vitest'
import { setActiveConnection } from '@/api/activeConnection'
import { getReceipts } from '@/api/writeReceipts'
import { writeScope } from '@/api/writeTarget'
import { assistantTools } from '@/features/assistant/tools'
import fixture from '@/test/tool_behavior.json'
import type { DataPoint } from '@/types/models'

const baseUrl = 'http://corec.invalid'
const inventory = new Map(Object.entries(fixture.get))

afterEach(() => {
  setActiveConnection(null)
  vi.unstubAllGlobals()
})

it.each(fixture.cases)('shared tool behavior: $name', async (tc) => {
  const tool = assistantTools(true).find((candidate) => candidate.name === tc.tool)
  if (!tool) throw new Error(`Missing tool: ${tc.tool}`)
  setActiveConnection({ instanceId: tc.name, baseUrl, secret: '', useProxy: 'direct' })
  const scope = writeScope()
  const posts: Record<string, unknown>[] = []
  const unexpected: string[] = []
  const gets = new Set<string>()
  const { post } = tc
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.slice(baseUrl.length)
    const method = init.method ?? 'GET'
    if (url.startsWith(baseUrl) && method === 'GET' && inventory.has(path)) {
      gets.add(path)
      return Response.json(inventory.get(path))
    }
    if (post && method === 'POST' && url === baseUrl + post.path) {
      const command = JSON.parse(String(init.body))
      posts.push(command)
      const body = JSON.stringify(post.body, (_, v) =>
        v === '$request_id' ? command.request_id : v,
      )
      return new Response(body, {
        status: post.status,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    // The executor catches transport errors, so check unexpected calls outside it too.
    unexpected.push(`${method} ${url}`)
    throw new Error(`Unexpected request: ${method} ${url}`)
  })

  const result = await tool.execute(structuredClone(tc.args))
  const content = JSON.parse(result.content)
  expect(unexpected).toEqual([])
  expect(posts).toHaveLength(post ? 1 : 0)
  if (post) {
    if (tc.tool === 'write_tag') {
      expect(gets).toEqual(new Set(inventory.keys()))
      expect(posts[0]).toEqual({ ...tc.args, request_id: expect.stringMatching(/\S/) })
    } else {
      expect(posts[0]).toEqual(tc.args)
    }
  }

  if (tc.error) {
    expect(result.failed).toBe(true)
    if (tc.error === 'ambiguous') {
      expect(result.toolError).toMatch(/ambiguous/i)
    } else {
      expect(tc.error).toBe('no-verdict')
      expect(content).not.toHaveProperty('valid')
      expect(result.toolError).toBe('bad request')
    }
    return
  }
  if (!tc.expect) throw new Error('Missing behavior expectation')
  if (tc.tool === 'write_tag') {
    const { outcome } = tc.expect
    expect(content.outcome).toBe(outcome)
    expect(result.failed ?? false).toBe(outcome !== 'confirmed')
    const receipts = getReceipts(scope)
    expect(receipts).toHaveLength(post ? 1 : 0)
    if (post) expect(receipts[0]).toMatchObject({ requestId: posts[0].request_id, state: outcome })
    if (outcome === 'confirmed') {
      expect(content).toMatchObject({ request_id: posts[0].request_id, readback: false })
    } else {
      expect(result.outcome).toBe(outcome)
    }
    return
  }
  expect(result.failed).not.toBe(true)
  if (tc.expect.points) {
    const { complete, matched, returned, tags } = content
    const points = Object.values<DataPoint>(tags).map(({ driver, device, tag, value }) => [
      driver,
      device,
      tag,
      value,
    ])
    expect({ complete, matched, returned, points: points.toSorted() }).toEqual({
      ...tc.expect,
      points: tc.expect.points.toSorted(),
    })
  } else if (tc.tool === 'preview_rules_batch') {
    expect(content).toEqual(tc.expect)
  } else {
    expect(content).toMatchObject(tc.expect)
  }
})
