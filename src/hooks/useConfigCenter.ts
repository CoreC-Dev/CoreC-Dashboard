import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import { useConfigSnapshot, useConfigs, useValidateConfig } from '@/api/hooks'
import { useApplyConfig } from '@/hooks/useApplyConfig'
import { useConfigCenterLoads } from '@/hooks/useConfigCenterLoads'
import { useConfigHistory } from '@/hooks/useConfigHistory'
import {
  formatValidationErrors,
  formatValidationWarnings,
  useConfigValidation,
} from '@/hooks/useConfigValidation'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useLogLevelPatch } from '@/hooks/useLogLevelPatch'
import { useStatusMessage } from '@/hooks/useStatusMessage'
import { useYamlApplyFlow } from '@/hooks/useYamlApplyFlow'
import { patchConfigSource } from '@/lib/configDraftYaml'
import { coreCConfigSchema } from '@/lib/configSchema'
import { DEFAULT_SAMPLE_YAML } from '@/lib/configTemplates'
import { parseConfigYaml, yamlDiffersFromConfig } from '@/lib/configYaml'
import { computeLcsDiff } from '@/lib/yamlDiff'
import {
  isYamlDirty,
  replaceEditor,
  savedSource,
  useConfigDraftStore,
} from '@/stores/configDraftStore'
import { useConfigStore } from '@/stores/configStore'

export type ConfigMode = 'form' | 'yaml'
export type DryRunResult =
  | { outcome: 'valid-with-warnings'; warnings: string[] }
  | { outcome: 'invalid'; error: string }
  | { outcome: 'request-failed'; error: string }

function setMode(mode: ConfigMode) {
  useConfigDraftStore.setState({ mode })
}

function setYamlContent(yaml: string) {
  useConfigDraftStore.setState({ yaml })
}

/** Compare each side with the last shared draft, not just the server config.
 * Comments and spacing can be merged with independent form edits in place. */
function bridgeAction() {
  const { workingConfig, dirty, workingETag } = useConfigStore.getState()
  const { yaml, syncedYaml, baseline, formBaseline } = useConfigDraftStore.getState()
  if (!workingConfig || !syncedYaml) return 'keep'
  if (baseline?.etag !== formBaseline?.etag || baseline?.yaml !== formBaseline?.yaml) {
    return dirty ? 'choose' : 'import'
  }
  if (!yamlDiffersFromConfig(yaml, workingConfig)) {
    if (workingETag === baseline?.etag) useConfigDraftStore.setState({ syncedYaml: yaml })
    return 'keep'
  }
  if (yaml === syncedYaml) {
    if (patchConfigSource(yaml, workingConfig) === null) return 'choose'
    return 'sync'
  }
  if (!dirty || !yamlDiffersFromConfig(syncedYaml, workingConfig)) return 'import'
  if (workingETag === baseline?.etag) {
    try {
      if (!yamlDiffersFromConfig(yaml, parseConfigYaml(syncedYaml))) {
        const merged = patchConfigSource(yaml, workingConfig)
        if (merged !== null) {
          useConfigDraftStore.setState({ yaml: merged, syncedYaml: merged })
          return 'keep'
        }
      }
    } catch {
      // A server-accepted document may not be representable by the form parser.
      return 'choose'
    }
  }
  return 'choose'
}

export function useConfigCenter() {
  const { t } = useTranslation()
  const {
    data: configData,
    refetch,
    isLoading: isLoadingConfigs,
    isError,
    error,
    isFetching: isFetchingConfigs,
  } = useConfigs()
  const rawConfigQuery = useConfigSnapshot()
  const validateMutation = useValidateConfig()
  const { statusMsg, setStatusMsg } = useStatusMessage(4500)
  const logLevel = useLogLevelPatch({ configData, setStatusMsg })
  const { history, clearHistory } = useConfigHistory()
  const [diffOpen, setDiffOpen] = useState(true)
  const [dryRunResult, setDryRunResult] = useState<DryRunResult | null>(null)
  const {
    savedConfig,
    savedETag,
    savedYaml,
    workingConfig,
    workingETag,
    dirty: configDirty,
    seedStatus,
    seedFromServer,
    getSavedYaml,
    getWorkingYaml: getStoreYaml,
    markSaved,
  } = useConfigStore()
  const mode = useConfigDraftStore((s) => s.mode)
  const yamlContent = useConfigDraftStore((s) => s.yaml)
  const baseline = useConfigDraftStore((s) => s.baseline)
  const formBaseline = useConfigDraftStore((s) => s.formBaseline)
  const syncedYaml = useConfigDraftStore((s) => s.syncedYaml)
  const editorDirty = useConfigDraftStore(isYamlDirty)
  const debouncedYaml = useDebouncedValue(yamlContent, 300)
  const loadId = useRef(0)
  useEffect(
    () => () => {
      loadId.current++
    },
    [],
  )
  useEffect(
    () =>
      useConfigDraftStore.subscribe((next, previous) => {
        if (next.yaml !== previous.yaml) setDryRunResult(null)
      }),
    [],
  )

  // Automatic reads supply only the initial baseline. A cached or background GET
  // cannot silently change the origin of an open or restored draft.
  useEffect(() => {
    const source = rawConfigQuery.data
    if (source?.yaml.trim() && !savedConfig) seedFromServer(source.yaml, source.etag)
  }, [rawConfigQuery.data, savedConfig, seedFromServer])

  const validation = useConfigValidation()
  const validationErrors = formatValidationErrors(validation)
  const validationWarnings = formatValidationWarnings(validation)
  const {
    openDialog: openApplyDialog,
    dialogProps: applyDialogProps,
    getFormYaml: getWorkingYaml,
  } = useApplyConfig({
    getWorkingYaml: getStoreYaml,
    getSavedYaml,
    markSaved,
    validationErrors,
    validationWarnings,
  })

  const loadFromYaml = (yaml: string, source = useConfigDraftStore.getState().baseline) => {
    if (!source) return t('configCenter.applyBlockedSeed')
    // Keep malformed collection shapes out of the structured editors, which
    // iterate their fields. Validation never replaces the user's source bytes.
    try {
      const check = coreCConfigSchema.safeParse(parseConfigYaml(yaml))
      const issue = check.error?.issues.find((issue) => issue.code === 'invalid_type')
      if (issue) return `${issue.path.join('.')}: ${issue.message}`
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    const err = useConfigStore.getState().loadFromYaml(yaml, source.etag)
    if (!err) useConfigDraftStore.setState({ syncedYaml: yaml, formBaseline: source })
    return err
  }

  const flow = useYamlApplyFlow({
    yamlContent,
    baseline,
    mode,
    setMode,
    loadFromYaml,
    getWorkingYaml,
    setStatusMsg,
    bridgeAction,
    setYamlContent: (yaml) => {
      useConfigDraftStore.setState({ yaml, baseline: formBaseline, syncedYaml: yaml })
    },
    onApplied: (yaml, etag) => {
      if (useConfigDraftStore.getState().yaml === yaml) {
        useConfigDraftStore.setState({ baseline: { yaml, etag }, syncedYaml: yaml })
      }
    },
  })

  const handleHotReload = () => {
    // A form copied to YAML is not an independent edit. Keep it synchronized
    // when the operator continues editing the same draft in code view.
    if (
      configDirty &&
      workingConfig &&
      syncedYaml &&
      baseline &&
      workingETag === baseline.etag &&
      yamlContent !== syncedYaml &&
      !yamlDiffersFromConfig(syncedYaml, workingConfig)
    ) {
      loadFromYaml(yamlContent)
    }
    flow.handleHotReload()
  }

  const loadServer = async () => {
    const generation = getConnectionGeneration()
    const id = ++loadId.current
    const current = () => generation === getConnectionGeneration() && id === loadId.current
    const editor = useConfigDraftStore.getState()
    const form = useConfigStore.getState()
    setStatusMsg(null)
    try {
      const { data } = await rawConfigQuery.refetch({ throwOnError: true })
      if (!current()) return
      if (
        editor.yaml !== useConfigDraftStore.getState().yaml ||
        form.workingConfig !== useConfigStore.getState().workingConfig
      ) {
        setStatusMsg({ type: 'error', text: t('config.draftChanged') })
        return
      }
      if (!data?.yaml.trim()) {
        setStatusMsg({ type: 'error', text: t('config.loadFromServerEmpty') })
        return
      }
      const err = form.replaceFromServer(data.yaml, data.etag)
      if (err) {
        setStatusMsg({ type: 'error', text: t('config.importYamlFailed', { error: err }) })
        return
      }
      replaceEditor(data)
      flow.setYamlApplyOpen(false)
      applyDialogProps.onOpenChange(false)
      setStatusMsg({ type: 'success', text: t('config.loadFromServerSuccess') })
      setMode('yaml')
    } catch (err) {
      if (!current()) return
      const message = err instanceof Error ? err.message : String(err)
      setStatusMsg({ type: 'error', text: t('config.loadFromServerFailed', { error: message }) })
    }
  }

  const revertWorkingConfig = () => {
    const state = useConfigStore.getState()
    state.revert()
    const source = savedSource()
    useConfigDraftStore.setState({ formBaseline: source, syncedYaml: source?.yaml ?? null })
  }

  const loads = useConfigCenterLoads({
    stage: (yaml) => {
      loadId.current++
      const source = savedSource()
      useConfigDraftStore.setState({ yaml, baseline: source, cursor: null, mode: 'yaml' })
      return loadFromYaml(yaml, source)
    },
    setStatusMsg,
    loadServer,
    discardForm: revertWorkingConfig,
    discardAll: () => {
      revertWorkingConfig()
      const source = savedSource()
      if (source) replaceEditor(source)
      else useConfigDraftStore.setState({ yaml: DEFAULT_SAMPLE_YAML, cursor: null, baseline: null })
      setStatusMsg(null)
    },
  })

  const handleFileDownload = () => {
    // Never serialize the working object in place of the visible YAML, even
    // when the draft is empty, invalid, or differs only by line endings.
    const draft = useConfigDraftStore.getState()
    const yaml = draft.mode === 'yaml' ? draft.yaml : getWorkingYaml()
    if (yaml == null) {
      setStatusMsg({ type: 'error', text: t('config.exportEmpty') })
      return
    }
    const url = URL.createObjectURL(new Blob([yaml], { type: 'text/yaml;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    const ts = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
    link.download = `corec-${draft.mode}-draft-${ts}.yaml`
    document.body.appendChild(link)
    try {
      link.click()
      setStatusMsg({ type: 'success', text: t('config.exported') })
    } finally {
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    }
  }

  const handleDryRunValidate = async () => {
    const generation = getConnectionGeneration()
    const current = () =>
      generation === getConnectionGeneration() &&
      yamlContent === useConfigDraftStore.getState().yaml
    setStatusMsg(null)
    try {
      const result = await validateMutation.mutateAsync(yamlContent)
      if (!current()) return
      if (!result.valid) {
        setDryRunResult({ outcome: 'invalid', error: result.error ?? '' })
      } else if (result.warnings?.length) {
        setDryRunResult({ outcome: 'valid-with-warnings', warnings: result.warnings })
      } else {
        setDryRunResult(null)
        setStatusMsg({ type: 'success', text: t('config.dryRunValid') })
      }
    } catch (err) {
      if (!current()) return
      const message = err instanceof Error ? err.message : String(err)
      setDryRunResult({ outcome: 'request-failed', error: message })
    }
  }

  const diffBaselineYaml = useMemo(
    () => savedYaml ?? (savedConfig && getSavedYaml()),
    [savedYaml, savedConfig, getSavedYaml],
  )
  const diffLines = useMemo(
    () =>
      diffBaselineYaml !== null && diffBaselineYaml !== debouncedYaml
        ? computeLcsDiff(diffBaselineYaml, debouncedYaml)
        : [],
    [diffBaselineYaml, debouncedYaml],
  )
  const formYaml = getWorkingYaml()
  const bridgeDiff = useMemo(
    () => (flow.bridgeTarget && formYaml !== null ? computeLcsDiff(formYaml, yamlContent) : []),
    [flow.bridgeTarget, formYaml, yamlContent],
  )

  return {
    ...flow,
    handleHotReload,
    ...logLevel,
    ...loads,
    configData,
    isLoadingConfigs,
    isError,
    error,
    isFetchingConfigs,
    refetch,
    rawConfigQuery,
    validateMutation,
    configDirty,
    editorDirty,
    staleDraft:
      (editorDirty && baseline?.etag !== savedETag) ||
      (configDirty && workingETag !== savedETag) ||
      ((editorDirty || configDirty) &&
        !!rawConfigQuery.data?.etag &&
        rawConfigQuery.data.etag !== savedETag &&
        !rawConfigQuery.isFetching),
    configWorkingExists: !!workingConfig,
    hasValidationErrors: validationErrors !== undefined,
    applyDialogProps,
    openApplyDialog,
    revertWorkingConfig,
    getSavedYaml,
    seedLoadFailed: !savedConfig && seedStatus === 'failed',
    seedStatus,
    retrySeed: () => void rawConfigQuery.refetch(),
    mode,
    setMode,
    yamlContent,
    setYamlContent,
    statusMsg,
    diffBaselineYaml,
    diffOpen,
    setDiffOpen,
    history,
    clearHistory,
    bridgeDiff,
    diffLines,
    hasDiffChanges: diffLines.some((line) => line.type !== 'equal'),
    dryRunResult,
    handleImportYamlToForm: () => flow.requestModeSwitch('form'),
    handleSyncFormToYaml: () => flow.requestModeSwitch('yaml'),
    handleFileDownload,
    handleDryRunValidate,
  }
}
