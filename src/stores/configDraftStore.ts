import { create } from 'zustand'
import { patchConfigSource } from '@/lib/configDraftYaml'
import { configEqual } from '@/lib/configHelpers'
import { DEFAULT_SAMPLE_YAML } from '@/lib/configTemplates'
import { parseConfigYaml } from '@/lib/configYaml'
import { type ConfigSnapshot, useConfigHistoryStore } from '@/stores/configHistoryStore'
import { type ConfigStoreState, useConfigStore } from '@/stores/configStore'
import type { ServerConfigSnapshot } from '@/types/configDocument'
import type { CoreCInstance } from '@/types/models'

type Owner = Pick<CoreCInstance, 'id' | 'baseUrl' | 'secret' | 'useProxy'>
type Source = Pick<ServerConfigSnapshot, 'yaml' | 'etag'>

export interface ConfigDraft {
  mode: 'form' | 'yaml'
  yaml: string
  baseline: Source | null
  formBaseline: Source | null
  /** Exact text at the last successful synchronization of both editors. */
  syncedYaml: string | null
  cursor: { lineNumber: number; column: number } | null
}

const empty: ConfigDraft = {
  mode: 'form',
  yaml: DEFAULT_SAMPLE_YAML,
  baseline: null,
  formBaseline: null,
  syncedYaml: null,
  cursor: null,
}

export const useConfigDraftStore = create<ConfigDraft>(() => empty)

export function isYamlDirty(draft = useConfigDraftStore.getState()): boolean {
  return draft.yaml !== (draft.baseline?.yaml ?? DEFAULT_SAMPLE_YAML)
}

export function hasConfigEdits(): boolean {
  return useConfigStore.getState().dirty || isYamlDirty()
}

interface ParkedDraft {
  editor: ConfigDraft
  form: ConfigStoreState | null
  history: ConfigSnapshot[]
}

// Ownership never appears in storage, URLs, React keys or UI labels.
const parked = new Map<Owner, ParkedDraft>()
let active: Owner | undefined

function sameOwner(a: Owner, b: Owner) {
  return (
    a.id === b.id &&
    a.baseUrl === b.baseUrl &&
    a.secret === b.secret &&
    (a.useProxy ?? 'auto') === (b.useProxy ?? 'auto')
  )
}

/** Called by the connection provider before rendering the authenticated workspace. */
export function activateConfigDrafts({ id, baseUrl, secret, useProxy }: Owner) {
  const owner = { id, baseUrl, secret, useProxy }
  if (active && sameOwner(active, owner)) return
  if (active) {
    const { mode, cursor } = useConfigDraftStore.getState()
    const pending = hasConfigEdits()
    const history = useConfigHistoryStore.getState().history
    if (pending || history.length || cursor || mode === 'yaml') {
      parked.set(active, {
        editor: pending ? useConfigDraftStore.getState() : { ...empty, mode, cursor },
        form: pending ? useConfigStore.getState() : null,
        history,
      })
    }
  }
  const key = Array.from(parked.keys()).find((key) => sameOwner(key, owner))
  const next = key && parked.get(key)
  if (key) parked.delete(key)
  active = owner
  useConfigStore.getState().reset()
  if (next?.form) useConfigStore.setState(next.form, true)
  useConfigHistoryStore.setState({ history: next?.history ?? [] })
  useConfigDraftStore.setState(next?.editor ?? empty, true)
  updateGuard()
}

function warnOnExit(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = ''
}

// Navigation and temporary disconnects retain drafts; a document unload does not.
function updateGuard() {
  if (typeof window === 'undefined') return
  if (hasConfigEdits() || Array.from(parked.values()).some(({ form }) => form)) {
    window.addEventListener('beforeunload', warnOnExit, true)
  } else {
    window.removeEventListener('beforeunload', warnOnExit, true)
  }
}

export function savedSource(form = useConfigStore.getState()): Source | null {
  const yaml = form.savedYaml ?? form.getSavedYaml()
  return yaml == null ? null : { yaml, etag: form.savedETag }
}

export function replaceEditor(source: Source) {
  useConfigDraftStore.setState({
    baseline: source,
    formBaseline: source,
    yaml: source.yaml,
    syncedYaml: source.yaml,
    cursor: null,
  })
}

// Also tracks saves and restores made while the Config Center is unmounted.
useConfigStore.subscribe((form, previous) => {
  if (!form.workingConfig && !form.savedConfig && form.seedStatus === 'idle') {
    useConfigDraftStore.setState(empty, true)
  } else if (
    form.savedConfig &&
    (form.savedConfig !== previous.savedConfig ||
      form.savedETag !== previous.savedETag ||
      form.savedYaml !== previous.savedYaml)
  ) {
    const source = savedSource(form)
    if (source) {
      const editor = useConfigDraftStore.getState()
      const clean = !isYamlDirty(editor) || editor.yaml === source.yaml
      const formBaseline =
        !form.dirty || !editor.formBaseline || (form.workingETag === source.etag && source.etag)
          ? source
          : editor.formBaseline
      if (clean) {
        useConfigDraftStore.setState({
          yaml: source.yaml,
          baseline: source,
          formBaseline,
          syncedYaml: source.yaml,
        })
      } else {
        // A first read may finish while the user is typing. Establish its version only.
        useConfigDraftStore.setState({
          baseline: editor.baseline ?? source,
          formBaseline,
          syncedYaml: editor.syncedYaml ?? source.yaml,
        })
      }
    }
  } else if (!form.dirty && previous.dirty) {
    useConfigDraftStore.setState({ formBaseline: savedSource(form) })
  }
  if (form.dirty !== previous.dirty) updateGuard()
})
useConfigDraftStore.subscribe((draft, previous) => {
  if (isYamlDirty(draft) !== isYamlDirty(previous)) updateGuard()
})

/** Called only after a conditional PATCH and its read-back. A changed log field,
 * invalid draft or unrelated server edit retains the original source version. */
export function rebaseYamlLogLevel(before: Source, after: Source) {
  const draft = useConfigDraftStore.getState()
  if (!before.etag || !after.etag || draft.baseline?.etag !== before.etag) return
  try {
    const original = parseConfigYaml(before.yaml)
    const next = parseConfigYaml(after.yaml)
    const level = next.global?.['log-level']
    if (!level) return
    const withLevel = (config: typeof original) => ({
      ...config,
      global: { ...config.global, 'log-level': level },
    })
    if (
      !configEqual(withLevel(original), next) ||
      !configEqual(parseConfigYaml(draft.baseline.yaml), original)
    )
      return
    const merge = (yaml: string) => {
      const config = parseConfigYaml(yaml)
      if (config.global?.['log-level'] !== original.global?.['log-level']) return null
      return patchConfigSource(yaml, withLevel(config))
    }
    const yaml = merge(draft.yaml)
    if (yaml == null) return
    const syncedYaml = draft.syncedYaml && merge(draft.syncedYaml)
    useConfigDraftStore.setState({ yaml, baseline: after, syncedYaml: syncedYaml ?? after.yaml })
  } catch {
    // Incomplete YAML is still a draft, never a reason to reserialize it.
  }
}
