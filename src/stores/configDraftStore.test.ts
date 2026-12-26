// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hasConfigEdits, rebaseYamlLogLevel, useConfigDraftStore } from '@/stores/configDraftStore'
import { useConfigStore } from '@/stores/configStore'

const before = { yaml: 'global:\n  log-level: info\n', etag: '"before"' }
const after = { yaml: 'global:\n  log-level: debug\n', etag: '"after"' }

beforeEach(() => {
  useConfigStore.getState().reset()
  useConfigStore.getState().seedFromServer(before.yaml, before.etag)
})
afterEach(() => useConfigStore.getState().reset())

describe('versioned editor draft', () => {
  it.each([
    ['broken: [', before, after],
    ['global:\n  log-level: error\n', before, after],
    [`${before.yaml}# note`, { ...before, etag: '"other"' }, after],
    [`${before.yaml}# note`, { ...before, etag: undefined }, after],
    [`${before.yaml}# note`, before, { ...after, yaml: `${after.yaml}node: {id: new}\n` }],
  ] as const)(
    'retains the original version on overlap, invalid text, or mismatched PATCH proof',
    (yaml, previous, next) => {
      useConfigDraftStore.setState({ yaml })
      rebaseYamlLogLevel(previous, next)
      expect(useConfigDraftStore.getState()).toMatchObject({ yaml, baseline: before })
      expect(hasConfigEdits()).toBe(true)
    },
  )

  it('handles delayed initial seeding without overwriting a half-typed draft', () => {
    useConfigStore.getState().reset()
    const yaml = '# a partial draft\nglobal: ['
    useConfigDraftStore.setState({ mode: 'yaml', yaml })
    useConfigStore.getState().seedFromServer(before.yaml, before.etag)
    expect(useConfigDraftStore.getState()).toMatchObject({ yaml, baseline: before, mode: 'yaml' })
    expect(hasConfigEdits()).toBe(true)
  })

  it('mirrors a clean restore while retaining a separate form draft and its source', () => {
    useConfigStore.getState().updateNodeField('id', 'local')
    useConfigStore.getState().markSavedFromYaml(after.yaml, after.etag)
    expect(useConfigDraftStore.getState()).toMatchObject({
      yaml: after.yaml,
      baseline: after,
      formBaseline: before,
    })
    expect(useConfigStore.getState()).toMatchObject({
      workingConfig: { node: { id: 'local' } },
      workingETag: before.etag,
      dirty: true,
    })
  })
})
