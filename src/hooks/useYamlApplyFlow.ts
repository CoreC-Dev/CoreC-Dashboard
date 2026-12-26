/**
 * YAML-mode apply flow for the Config Center.
 *
 * Owns everything specific to applying the RAW YAML editor content:
 * - the YAML-mode apply confirmation dialog state (open/error),
 * - the hot-reload acknowledgement guard: when the editor content
 * does not include the form side's unapplied edits, the operator must
 * explicitly acknowledge that those edits are NOT part of this apply,
 * - the mode-switch bridge: switching Form/YAML views with diverged
 * content asks which side to keep,
 * - the confirmed apply itself: PUT /configs → snapshot → record the
 * APPLIED YAML as the saved baseline (markSavedFromYaml); divergent
 * form edits stay pending,
 * - the seed guard: no PUT while the server config is unknown.
 *
 * The caller (useConfigCenter) keeps owning yamlContent/mode state and
 * passes accessors in; the page consumes everything through
 * useConfigCenter's return value.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ConfigMode } from '@/hooks/useConfigCenter'
import { useConfigPut } from '@/hooks/useConfigPut'
import type { StatusMessage } from '@/hooks/useStatusMessage'
import { yamlDiffersFromConfig } from '@/lib/configYaml'
import { useConfigDraftStore } from '@/stores/configDraftStore'
import { isSeedBlocked, useConfigStore } from '@/stores/configStore'

interface YamlApplyFlowOptions {
  /** Current Monaco editor content (the YAML that would be PUT). */
  yamlContent: string
  /** Null until the editor has a known server snapshot (possibly unversioned). */
  baseline: { yaml: string; etag?: string } | null
  /** Setter for the editor content (used by the bridge "keep form" choice). */
  setYamlContent: (yaml: string) => void
  /** Decides whether a view switch is lossless using the last common draft. */
  bridgeAction: () => 'keep' | 'import' | 'sync' | 'choose'
  /** Current editing mode. */
  mode: ConfigMode
  /** Raw mode setter (bridge switches only after the user picked a side). */
  setMode: (mode: ConfigMode) => void
  /** Parse YAML into the configStore form side (bridge "keep YAML"). */
  loadFromYaml: (yaml: string) => string | null
  /** Dump the configStore working config to YAML (bridge "keep form"). */
  getWorkingYaml: () => string | null
  /** Transient status strip setter, shared with the caller. */
  setStatusMsg: (msg: StatusMessage) => void
  /** Applied YAML and server version for the editor baseline. */
  onApplied: (appliedYaml: string, etag?: string) => void
}

export function useYamlApplyFlow(options: YamlApplyFlowOptions) {
  const { yamlContent, setYamlContent, mode, setMode, loadFromYaml, getWorkingYaml } = options
  const { t } = useTranslation()
  const {
    updateMutation,
    dialogProps: yamlDialogProps,
    setOpen: setYamlApplyOpen,
    conflict,
  } = useConfigPut({
    source: 'yaml',
    beforeYaml: options.baseline?.yaml ?? null,
    afterYaml: yamlContent,
    etag: options.baseline?.etag,
    blocked: useConfigStore(isSeedBlocked),
    isCurrent: () => {
      const draft = useConfigDraftStore.getState()
      return (
        !!options.baseline &&
        draft.baseline === options.baseline &&
        draft.yaml === yamlContent &&
        !isSeedBlocked(useConfigStore.getState())
      )
    },
    onApplied: (yaml, etag, receipt) => {
      const syncErr = useConfigStore.getState().markSavedFromYaml(yaml, etag)
      const unsaved = receipt?.persistence === 'failed' || receipt?.persistence === 'no-path'
      options.setStatusMsg(
        syncErr
          ? { type: 'error', text: t('configCenter.applySyncFailed', { error: syncErr }) }
          : unsaved
            ? { type: 'error', text: t('configReceipt.unsaved') }
            : { type: 'success', text: t('config.reloadSuccess') },
      )
      options.onApplied(yaml, etag)
    },
  })
  // `bridgeTarget` holds the mode the user tried to switch to while form and
  // YAML had diverged (3-way dialog: import / overwrite / cancel).
  // `applyGuardOpen` gates hot reload when the editor content does not
  // include the form side's unapplied edits.
  const [bridgeTarget, setBridgeTarget] = useState<ConfigMode | null>(null)
  const [applyGuardOpen, setApplyGuardOpen] = useState(false)

  const yamlDiffersFromForm = (): boolean => {
    const { dirty, workingConfig } = useConfigStore.getState()
    return dirty && yamlDiffersFromConfig(yamlContent, workingConfig)
  }

  // Both the view tabs and the explicit synchronization buttons use this gate.
  const requestModeSwitch = (next: ConfigMode) => {
    if (next === mode) return
    const action = options.bridgeAction()
    if (action === 'choose') setBridgeTarget(next)
    else if (action === 'import' && next === 'form') importEditor(next)
    else if (action === 'sync' && next === 'yaml') syncForm(next)
    else setMode(next)
  }

  const importEditor = (target: ConfigMode | null) => {
    setBridgeTarget(null)
    const err = loadFromYaml(yamlContent)
    if (err) {
      options.setStatusMsg({ type: 'error', text: t('config.importYamlFailed', { error: err }) })
      return
    }
    options.setStatusMsg({ type: 'success', text: t('config.importYamlSuccess') })
    if (target) setMode(target)
  }

  const syncForm = (target: ConfigMode | null) => {
    setBridgeTarget(null)
    const yaml = getWorkingYaml()
    if (!yaml) {
      options.setStatusMsg({ type: 'error', text: t('config.syncFormEmpty') })
      return
    }
    setYamlContent(yaml)
    if (target) setMode(target)
  }

  const bridgeImport = () => importEditor(bridgeTarget)
  const bridgeOverwrite = () => syncForm(bridgeTarget)
  const bridgeCancel = () => setBridgeTarget(null)

  const handleHotReload = () => {
    if (updateMutation.isPending) return
    // Never offer the hot-reload path while the server config is
    // unknown: the PUT would replace a config we could never show a diff
    // for (the editor would still hold DEFAULT_SAMPLE_YAML).
    if (!options.baseline || isSeedBlocked(useConfigStore.getState())) {
      options.setStatusMsg({ type: 'error', text: t('configCenter.applyBlockedSeed') })
      return
    }
    // When the editor content does not include the form side's
    // unapplied edits, gate the apply behind an explicit acknowledgement.
    if (yamlDiffersFromForm()) {
      setApplyGuardOpen(true)
      return
    }
    setYamlApplyOpen(true)
  }

  const applyGuardProceed = () => {
    setApplyGuardOpen(false)
    setYamlApplyOpen(true)
  }

  const applyGuardCancel = () => setApplyGuardOpen(false)

  return {
    updateMutation,
    yamlDialogProps,
    yamlApplying: yamlDialogProps.applying,
    yamlApplyOpen: yamlDialogProps.open,
    setYamlApplyOpen,
    yamlConflict: conflict,
    yamlApplyError: yamlDialogProps.applyError ?? null,
    yamlApplyWarnings: yamlDialogProps.validationWarnings,
    handleYamlApplyConfirm: yamlDialogProps.onConfirm,
    requestModeSwitch,
    bridgeTarget,
    bridgeImport,
    bridgeOverwrite,
    bridgeCancel,
    applyGuardOpen,
    applyGuardProceed,
    applyGuardCancel,
    handleHotReload,
  }
}
