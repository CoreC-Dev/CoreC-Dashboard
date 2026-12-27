import { beforeEach, describe, expect, it, vi } from 'vitest'
import { assistantTools } from '@/features/assistant/tools'

const apiRequestMock = vi.hoisted(() => vi.fn())
let ApiErrorCtor: typeof import('@/api/client').ApiError
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  apiRequest: (...args: unknown[]) => apiRequestMock(...args),
}))

beforeEach(async () => {
  apiRequestMock.mockReset()
  ApiErrorCtor = (await import('@/api/client')).ApiError
})

function tool(name: string) {
  const spec = assistantTools(false).find((t) => t.name === name)
  if (!spec) throw new Error(`read-only tool ${name} is missing`)
  return spec
}

const catalogPage = {
  tags: [
    { driver: 'plc 1&2', name: 'temp', address: '40001', type: 'float32', protect: 'read-only' },
  ],
  total: 3,
  next_cursor: '2',
}

const previewResponse = {
  results: [
    { index: 0, matched: true, expected: false, ok: false },
    { index: 1, matched: false, ok: true },
  ],
  errors: 0,
}

describe('configured catalog and rule preview tools', () => {
  it('advertises both tools as read-only and bounds the batch schema', () => {
    expect(tool('get_tags_catalog').toolClass).toBe('read')
    const preview = tool('preview_rules_batch')
    expect(preview.toolClass).toBe('read')
    expect(preview.schema.required).toEqual(['match', 'cases'])
    expect(preview.schema.properties).toMatchObject({
      cases: { type: 'array', minItems: 1, maxItems: 20, items: { required: ['point'] } },
    })
  })

  it('forwards catalog filters and page cursor, preserving the response page', async () => {
    apiRequestMock.mockResolvedValue(catalogPage)
    const result = await tool('get_tags_catalog').execute({
      driver: 'plc 1&2',
      limit: 2,
      cursor: '1+&',
    })
    expect(result.failed).toBeUndefined()
    const url = new URL(apiRequestMock.mock.calls[0][0], 'http://corec.invalid')
    expect(url.pathname).toBe('/tags/catalog')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      driver: 'plc 1&2',
      limit: '2',
      cursor: '1+&',
    })
    expect(JSON.parse(result.content)).toEqual(catalogPage)
    expect(result.summary).toContain('more pages')
  })

  it('leaves the default page size and first cursor to CoreC', async () => {
    apiRequestMock.mockResolvedValue({ tags: [], total: 0 })
    const result = await tool('get_tags_catalog').execute({})
    expect(result.failed).toBeUndefined()
    expect(apiRequestMock).toHaveBeenCalledWith('/tags/catalog')
    expect(JSON.parse(result.content)).toEqual({ tags: [], total: 0 })
  })

  it('keeps continuation metadata ahead of clipped catalog entries', async () => {
    apiRequestMock.mockResolvedValue({
      ...catalogPage,
      tags: Array.from({ length: 500 }, (_, i) => ({
        ...catalogPage.tags[0],
        name: `tag-${i}`,
        address: 'x'.repeat(500),
      })),
      total: 1000,
      next_cursor: '500',
    })
    const result = await tool('get_tags_catalog').execute({ limit: 500 })
    expect(result.failed).toBeUndefined()
    expect(result.content).toContain('"next_cursor":"500"')
    expect(result.content).toContain('truncated')
  })

  it.each([
    { limit: 0 },
    { limit: -1 },
    { limit: 1.5 },
    { limit: 501 },
    { limit: '2' },
    { limit: null },
    { driver: 1 },
    { cursor: 0 },
  ])('refuses malformed catalog arguments before HTTP: %j', async (args) => {
    const result = await tool('get_tags_catalog').execute(args)
    expect(result.failed).toBe(true)
    expect(apiRequestMock).not.toHaveBeenCalled()
  })

  it('parses catalog responses and strips non-catalog settings', async () => {
    apiRequestMock.mockResolvedValue({
      ...catalogPage,
      settings: { password: 'secret' },
      tags: [{ ...catalogPage.tags[0], settings: { password: 'secret' }, value: 123 }],
    })
    const result = await tool('get_tags_catalog').execute({})
    expect(result.failed).toBeUndefined()
    expect(JSON.parse(result.content)).toEqual(catalogPage)
    expect(result.content).not.toContain('secret')
  })

  it('rejects malformed catalog responses rather than inventing an empty page', async () => {
    apiRequestMock.mockResolvedValue({ tags: null, total: 0 })
    const result = await tool('get_tags_catalog').execute({})
    expect(result.failed).toBe(true)
  })

  it('posts partial sample points and preserves expected:false and omitted expectations', async () => {
    apiRequestMock.mockResolvedValue(previewResponse)
    const cases = [
      {
        point: { driver: 'plc', tag: 'temp', value: 95, metadata: { unit: 'C' } },
        expected: false,
      },
      { point: { value: 20 } },
    ]
    const result = await tool('preview_rules_batch').execute({ match: 'value > 90', cases })
    expect(result.failed).toBeUndefined()
    const [path, opts] = apiRequestMock.mock.calls[0]
    expect(path).toBe('/rules/preview/batch')
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toEqual({ match: 'value > 90', cases })
    expect(JSON.parse(result.content)).toEqual(previewResponse)
    expect(result.summary).toContain('1 mismatch')
  })

  it('accepts the maximum batch without invoking actions or config writes', async () => {
    apiRequestMock.mockResolvedValue({
      results: Array.from({ length: 20 }, (_, index) => ({ index, matched: true, ok: true })),
      errors: 0,
    })
    const cases = Array.from({ length: 20 }, () => ({ point: {} }))
    const result = await tool('preview_rules_batch').execute({ match: 'ALL', cases })
    expect(result.failed).toBeUndefined()
    expect(apiRequestMock).toHaveBeenCalledTimes(1)
    expect(apiRequestMock.mock.calls[0][0]).toBe('/rules/preview/batch')
  })

  it('returns compile and per-case errors as normal verdicts', async () => {
    const response = {
      compile_error: 'unexpected token',
      results: [{ index: 0, matched: false, ok: false }],
      errors: 1,
    }
    apiRequestMock.mockResolvedValue(response)
    const result = await tool('preview_rules_batch').execute({
      match: 'value >',
      cases: [{ point: {} }],
    })
    expect(result.failed).toBeUndefined()
    expect(JSON.parse(result.content)).toEqual(response)
    expect(result.summary).toContain('1 compile error')
    expect(result.summary).toContain('0 mismatch')
    expect(result.summary).toContain('0 error')
    apiRequestMock.mockResolvedValue({
      errors: 1,
      results: [{ index: 0, matched: false, ok: false, error: 'bad type', expected: true }],
    })
    const evaluated = await tool('preview_rules_batch').execute({
      match: 'value > 90',
      cases: [{ point: { value: 'abc' }, expected: true }],
    })
    expect(evaluated.summary).toContain('1 error')
    expect(evaluated.summary).toContain('0 mismatch')
  })

  it.each([
    {},
    { match: '', cases: [{ point: {} }] },
    { match: 1, cases: [{ point: {} }] },
    { match: 'ALL' },
    { match: 'ALL', cases: null },
    { match: 'ALL', cases: [] },
    { match: 'ALL', cases: [null] },
    { match: 'ALL', cases: [{}] },
    { match: 'ALL', cases: [{ point: null }] },
    { match: 'ALL', cases: [{ point: [] }] },
    { match: 'ALL', cases: [{ point: {}, expected: 'false' }] },
    { match: 'ALL', cases: [{ point: {}, expected: null }] },
    { match: 'ALL', cases: Array.from({ length: 21 }, () => ({ point: {} })) },
  ])('refuses malformed batch arguments before HTTP: %j', async (args) => {
    const result = await tool('preview_rules_batch').execute(args)
    expect(result.failed).toBe(true)
    expect(apiRequestMock).not.toHaveBeenCalled()
  })

  it('rejects malformed preview responses', async () => {
    apiRequestMock.mockResolvedValue({ results: [{ index: 0, matched: true }], errors: 0 })
    const result = await tool('preview_rules_batch').execute({
      match: 'ALL',
      cases: [{ point: {} }],
    })
    expect(result.failed).toBe(true)
  })

  it.each([400, 401, 429, 501, 503])(
    'keeps HTTP %d failures in the error channel',
    async (status) => {
      apiRequestMock.mockRejectedValue(
        new ApiErrorCtor(status, `HTTP ${status}`, '{"error":"engine reason"}'),
      )
      for (const [name, args] of [
        ['get_tags_catalog', {}],
        ['preview_rules_batch', { match: 'ALL', cases: [{ point: {} }] }],
      ] as const) {
        const result = await tool(name).execute(args)
        expect(result.failed).toBe(true)
        expect(result.toolError).toBe('engine reason')
      }
    },
  )
})
