/**
 * Config Working-Copy Store: workingConfig/savedConfig/dirty + entity CRUD
 * (delegates to lib/configYaml). YAML enters via loadFromYaml (upload/paste)
 * or seedFromServer (GET /configs/raw); the apply hooks PUT the YAML back
 * via useUpdateConfig.
 *
 * Dirty tracking: `savedConfig` is the last successfully applied snapshot.
 * `workingConfig` is what the user is editing. `dirty` = they differ.
 * `revert()` discards working changes back to the last saved state.
 *
 * PUT /configs is a full hot-reload (non-atomic, suspends the engine):
 * the UI never auto-saves; all saves are explicit user actions with a
 * confirmation dialog showing the YAML diff.
 */
import { create } from 'zustand'
import { configEqual, setNestedPath } from '@/lib/configHelpers'
import { applyProposalChanges, type ProjectionProof } from '@/lib/configPatch'
import { parseConfigYaml } from '@/lib/configYaml'
import { createCrudSlice } from '@/stores/slices/configCrudSlice'
import { createGetterSlice } from '@/stores/slices/configGetterSlice'
import type {
  CoreCConfig,
  DerivedTagConfig,
  DriverConfig,
  RuleConfig,
  RuleProviderConfig,
  TransportConfig,
} from '@/types/config'
import type { ServerConfigSnapshot } from '@/types/configDocument'
import {
  type ConfigProposal,
  configProposalSchema,
  type PatchOutcome,
} from '@/types/configProposal'

function readPath(root: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object' && !Array.isArray(acc)) {
      return (acc as Record<string, unknown>)[key]
    }
    return undefined
  }, root)
}

/**
 * True when "Create" (resetToEmpty) or "Apply" would risk wiping a server
 * config we have never seen: the auto-seed fetch has not succeeded AND no
 * saved baseline exists.
 *
 * Consumers can use it as a stable boolean Zustand selector:
 * const blocked = useConfigStore((s) => isSeedBlocked(s))
 */
export function isSeedBlocked(s: Pick<ConfigStoreState, 'savedConfig' | 'seedStatus'>): boolean {
  return !s.savedConfig && (s.seedStatus === 'loading' || s.seedStatus === 'failed')
}

export interface ConfigStoreState {
  /** The config the user is currently editing (may have unsaved changes). */
  workingConfig: CoreCConfig | null
  /** The draft can predate the saved snapshot when another editor applied first. */
  workingETag?: string
  savedETag?: string
  /** Exact source for the saved version, including comments and environment references. */
  savedYaml?: string
  /** The last successfully applied config (for diff/revert). null = never saved. */
  savedConfig: CoreCConfig | null
  /** True when workingConfig differs from savedConfig (has unsaved changes). */
  dirty: boolean
  /** Status of the auto-seed from GET /configs/raw. The
   * store owns it so every "Create"/"Apply" entry — on any admin page —
   * can consult one shared truth about whether the server config was
   * ever loaded. 'idle' = auto-load not started (user-supplied YAML / tests). */
  seedStatus: 'idle' | 'loading' | 'ready' | 'failed'
  /** Why the auto-seed failed (fetch error or parse error). Diagnostic raw
   *  string; user-facing copy is i18n'd at the display sites. */
  seedError: string | null

  /** Load config from a YAML string (uploaded file or pasted YAML).
   *  Returns the error message on failure, or null on success — so callers
   *  can react to the result synchronously without reading store.getState(). */
  loadFromYaml: (yaml: string, etag?: string) => string | null
  /** Explicit reload replaces both drafts and versions together. */
  replaceFromServer: (yaml: string, etag?: string) => string | null
  /** Apply a model's field-level proposal to the working copy only: secrets
   *  are refused, unmatched paths are reported, savedConfig is untouched. */
  stageProposal: (
    proposal: ConfigProposal,
    expectedTarget: ConfigProposal['target'],
    proof?: ProjectionProof,
  ) => { applied: number; skipped: PatchOutcome[] } | null
  /** Seed the store from the live server config (auto-load on admin mount).
   *  If workingConfig is null, seeds both workingConfig and savedConfig.
   *  If workingConfig exists but savedConfig is null (race: resetToEmpty was
   *  called before auto-load completed), backfills savedConfig and merges the
   *  global section (api.listen/secret) into workingConfig so it is not
   *  silently dropped on the next Apply. No-op if both are already set. */
  seedFromServer: (yaml: string, etag?: string) => string | null
  /** Start a new empty config, preserving the global section (api.listen/secret)
   * from savedConfig when available. Returns false (no state change) when
   * the server config has not been loaded and no baseline exists. Callers
   * that open editors on "Create" should treat false as "do not proceed". */
  resetToEmpty: () => boolean
  /** Record that the GET /configs/raw auto-seed fetch is in flight. */
  markSeedLoading: () => void
  /** Record that the auto-seed succeeded — Create/Apply are safe. */
  markSeedReady: () => void
  /** Record why the auto-seed failed — Create/Apply stay blocked until a
   *  retry succeeds (or a config is loaded manually, which sets a baseline). */
  markSeedFailed: (error: string) => void

  // Entity CRUD delegates to configYaml.ts pure helpers.

  upsertDriver: (driver: DriverConfig) => boolean
  removeDriver: (name: string) => void
  upsertTransport: (transport: TransportConfig) => boolean
  removeTransport: (name: string) => void
  upsertRule: (rule: RuleConfig) => boolean
  removeRule: (name: string) => void
  upsertRuleProvider: (provider: RuleProviderConfig) => boolean
  removeRuleProvider: (name: string) => void
  upsertRuleGroup: (name: string, rules: RuleConfig[]) => boolean
  removeRuleGroup: (name: string) => void
  upsertDerivedTag: (tag: DerivedTagConfig) => boolean
  removeDerivedTag: (name: string) => void

  /** Update a single field inside the global section (shallow path: 'log-level', 'api.listen', etc.). */
  updateGlobalField: (path: string, value: unknown) => void
  /** Update a single field inside the node section. */
  updateNodeField: (path: string, value: unknown) => void
  /** Record a zero-downtime global patch (e.g. PATCH /configs log-level):
   * the live SERVER config changed, so the saved baseline adopts the new
   * value. The working copy mirrors it ONLY when the user has no unapplied
   * edit at that path — a pending edit always wins and stays dirty. */
  applyGlobalPatch: (
    path: string,
    value: unknown,
    proof?: {
      before: ServerConfigSnapshot
      after: ServerConfigSnapshot
      receiptETag: string
    },
  ) => boolean

  /** Mark the current workingConfig as saved (call after successful PUT).
   *  Only correct when the PUT payload WAS the working config (list-page
   *  applies). For YAML-mode applies see markSavedFromYaml. */
  markSaved: (etag?: string, submitted?: CoreCConfig | null, yaml?: string) => void
  /** Record a successful PUT /configs whose payload was the given YAML —
   * which may differ from the working config (YAML-mode hot reload).
   * The saved baseline becomes the parsed applied YAML (server truth).
   * The working config is adopted wholesale only when it has no divergent
   * edits; otherwise unapplied form edits stay pending and dirty remains
   * true, so the unsaved-changes banner keeps telling the truth.
   * Returns the parse error message on failure (state unchanged), or null. */
  markSavedFromYaml: (yaml: string, etag?: string) => string | null
  /** Discard working changes, revert to the last saved config. */
  revert: () => void
  /** Reset the store to its initial empty state. */
  reset: () => void

  // Derived getters are not reactive; call on demand.

  /** Patch the saved source; null if absent or the edit needs a regenerated preview. */
  getWorkingYaml: () => string | null
  /** Exact saved source when available, otherwise a serialized baseline. */
  getSavedYaml: () => string | null
  /** Find a driver/transport/rule by name in the working config. */
  findDriver: (name: string) => DriverConfig | undefined
  findTransport: (name: string) => TransportConfig | undefined
  findRule: (name: string) => RuleConfig | undefined
  findRuleProvider: (name: string) => RuleProviderConfig | undefined
  findRuleGroup: (name: string) => RuleConfig[] | undefined
  findDerivedTag: (name: string) => DerivedTagConfig | undefined
  /** Check name uniqueness in the working config. */
  isDriverNameUnique: (name: string) => boolean
  isTransportNameUnique: (name: string) => boolean
  isRuleNameUnique: (name: string) => boolean
  isRuleProviderNameUnique: (name: string) => boolean
  isRuleGroupNameUnique: (name: string) => boolean
  isDerivedTagNameUnique: (name: string) => boolean
}

export const useConfigStore = create<ConfigStoreState>((set, get) => {
  const commit = (next: CoreCConfig): void =>
    set({ workingConfig: next, dirty: !configEqual(next, get().savedConfig) })

  return {
    workingConfig: null,
    savedConfig: null,
    dirty: false,
    seedStatus: 'idle',
    seedError: null,

    loadFromYaml: (yaml, etag = get().workingETag) => {
      const { savedConfig, seedStatus } = get()
      if (!savedConfig && seedStatus === 'idle') return get().replaceFromServer(yaml, etag)
      try {
        const config = parseConfigYaml(yaml)
        set({
          workingConfig: config,
          workingETag: etag,
          dirty: !configEqual(config, savedConfig),
        })
        return null
      } catch (err: unknown) {
        return err instanceof Error ? err.message : String(err)
      }
    },

    replaceFromServer: (yaml, etag) => {
      try {
        const config = parseConfigYaml(yaml)
        set({
          workingConfig: config,
          savedConfig: config,
          savedYaml: yaml,
          workingETag: etag,
          savedETag: etag,
          dirty: false,
        })
        return null
      } catch (err: unknown) {
        return err instanceof Error ? err.message : String(err)
      }
    },

    stageProposal: (proposal, expectedTarget, proof) => {
      const parsed = configProposalSchema.safeParse(proposal)
      const { workingConfig: working, savedConfig: saved, workingETag, savedETag } = get()
      if (
        !parsed.success ||
        !working ||
        !saved ||
        workingETag !== savedETag ||
        !proof?.source ||
        !proof.current ||
        parsed.data.config_digest !== proof.source.config_digest ||
        parsed.data.config_digest !== proof.current.config_digest ||
        parsed.data.target.kind !== expectedTarget.kind ||
        parsed.data.target.name !== expectedTarget.name
      )
        return null

      const { config, outcomes } = applyProposalChanges(
        working,
        parsed.data.target,
        parsed.data.changes,
        { ...proof, saved },
      )
      if (!config) return null
      const skipped = outcomes.filter((outcome) => !outcome.applied)
      const applied = outcomes.length - skipped.length
      if (applied > 0) commit(config as typeof working)
      return { applied, skipped }
    },

    seedFromServer: (yaml, etag) => {
      const { workingConfig, savedConfig } = get()
      if (!workingConfig) return get().replaceFromServer(yaml, etag)
      if (savedConfig) return null
      try {
        const config = parseConfigYaml(yaml)
        // Backfill a create that raced the first server load without losing API credentials.
        const global = workingConfig.global ?? config.global
        set({
          workingConfig: { ...workingConfig, global },
          savedConfig: config,
          savedYaml: yaml,
          workingETag: etag,
          savedETag: etag,
        })
        return null
      } catch (err: unknown) {
        return err instanceof Error ? err.message : String(err)
      }
    },

    resetToEmpty: () => {
      const state = get()
      if (isSeedBlocked(state)) return false
      const global = state.savedConfig?.global
      set({
        workingConfig: global ? { global } : {},
        workingETag: state.savedETag,
        dirty: true,
      })
      return true
    },

    markSeedLoading: () => set({ seedStatus: 'loading' }),
    markSeedReady: () => set({ seedStatus: 'ready', seedError: null }),
    markSeedFailed: (error: string) => set({ seedStatus: 'failed', seedError: error }),

    updateGlobalField: (path: string, value: unknown) => {
      const { workingConfig } = get()
      if (!workingConfig) return
      const global = { ...(workingConfig.global ?? {}) } as Record<string, unknown>
      setNestedPath(global, path, value)
      const next = { ...workingConfig, global }
      commit(next)
    },

    updateNodeField: (path: string, value: unknown) => {
      const { workingConfig } = get()
      if (!workingConfig) return
      const node = { ...(workingConfig.node ?? {}) } as Record<string, unknown>
      setNestedPath(node, path, value)
      const next = { ...workingConfig, node }
      commit(next)
    },

    applyGlobalPatch: (path, value, proof) => {
      const { workingConfig, savedConfig, workingETag, savedETag } = get()
      if (savedETag && !proof) return false
      // The live server config changed → the saved baseline adopts it.
      let nextSaved = savedConfig
      if (savedConfig) {
        nextSaved = structuredClone(savedConfig)
        const savedGlobal = { ...(nextSaved.global ?? {}) } as Record<string, unknown>
        setNestedPath(savedGlobal, path, value)
        nextSaved.global = savedGlobal
      }
      if (proof) {
        const { before, after, receiptETag } = proof
        if (!before.etag || savedETag !== before.etag || !receiptETag || after.etag !== receiptETag)
          return false
        try {
          if (
            !configEqual(savedConfig, parseConfigYaml(before.yaml)) ||
            !configEqual(nextSaved, parseConfigYaml(after.yaml))
          )
            return false
        } catch {
          return false
        }
      }
      // Mirror into the working copy only when the user has no unapplied
      // edit at this path (their pending value wins and stays dirty).
      // configEqual's deepEqual handles primitives via ===, so reusing it
      // for path values is safe.
      let nextWorking = workingConfig
      let nextVersion = workingETag
      if (workingConfig && workingETag === savedETag) {
        const workingHasPendingEdit = !configEqual(
          readPath(workingConfig.global, path) as CoreCConfig | null,
          readPath(savedConfig?.global, path) as CoreCConfig | null,
        )
        if (!workingHasPendingEdit) {
          const workingGlobal = { ...(workingConfig.global ?? {}) } as Record<string, unknown>
          setNestedPath(workingGlobal, path, value)
          nextWorking = { ...workingConfig, global: workingGlobal }
          nextVersion = proof?.after.etag
        }
      }
      set({
        workingConfig: nextWorking,
        workingETag: nextVersion,
        savedConfig: nextSaved,
        savedYaml: proof?.after.yaml,
        savedETag: proof?.after.etag,
        dirty: !configEqual(nextWorking, nextSaved),
      })
      return true
    },

    markSaved: (etag = get().workingETag, submitted = get().workingConfig, yaml) => {
      const dirty = !configEqual(get().workingConfig, submitted)
      set({
        savedConfig: submitted ? structuredClone(submitted) : null,
        savedYaml: yaml,
        savedETag: etag,
        workingETag: dirty ? get().workingETag : etag,
        dirty,
      })
    },

    // A YAML-mode hot reload PUTs the editor text, which can differ
    // from the configStore working config (the form side). Baseline =
    // what the server actually accepted; the form side keeps its
    // unapplied edits pending.
    markSavedFromYaml: (yaml, etag = get().workingETag) => {
      try {
        const applied = parseConfigYaml(yaml)
        const { workingConfig, savedConfig } = get()
        // Adopt the applied YAML wholesale when the form side has nothing
        // pending: either it is clean (working == last saved baseline) or its
        // edits were included in the applied YAML (user bridged form → YAML
        // before applying). Only genuinely pending, unsent edits are kept.
        const formIsClean = !workingConfig || configEqual(workingConfig, savedConfig)
        const editsIncluded = !!workingConfig && configEqual(workingConfig, applied)
        if (formIsClean || editsIncluded) {
          set({
            workingConfig: applied,
            savedConfig: applied,
            savedYaml: yaml,
            workingETag: etag,
            savedETag: etag,
            dirty: false,
          })
        } else {
          // Form edits exist that the applied YAML does not include. Keep
          // them in the working config and only move the saved baseline.
          set({ savedConfig: applied, savedYaml: yaml, savedETag: etag, dirty: true })
        }
        return null
      } catch (err: unknown) {
        // The server accepted the config but our parser rejects it (schema
        // skew). Change nothing: keeping the stale baseline means the next
        // apply diff shows MORE changes, which is the safe direction.
        return err instanceof Error ? err.message : String(err)
      }
    },

    revert: () => {
      const { savedConfig, savedETag } = get()
      set({
        workingConfig: savedConfig ? structuredClone(savedConfig) : null,
        workingETag: savedETag,
        dirty: false,
      })
    },

    reset: () => {
      set({
        workingConfig: null,
        savedConfig: null,
        workingETag: undefined,
        savedETag: undefined,
        savedYaml: undefined,
        dirty: false,
        seedStatus: 'idle',
        seedError: null,
      })
    },

    ...createCrudSlice(set, get),
    ...createGetterSlice(set, get),
  }
})
