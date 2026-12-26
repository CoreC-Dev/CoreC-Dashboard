import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useConfigPut } from '@/hooks/useConfigPut'
import { patchConfigSource } from '@/lib/configDraftYaml'
import { dumpConfigYaml } from '@/lib/configYaml'
import { type ConfigDraft, useConfigDraftStore } from '@/stores/configDraftStore'
import { type ConfigStoreState, isSeedBlocked, useConfigStore } from '@/stores/configStore'
import { pushToast } from '@/stores/toastStore'

interface UseApplyConfigOptions {
  getWorkingYaml: () => string | null
  getSavedYaml: () => string | null
  markSaved: ConfigStoreState['markSaved']
  validationErrors: string[] | undefined
  validationWarnings?: string[]
}

function formSource({ formBaseline, baseline, syncedYaml }: ConfigDraft) {
  return formBaseline?.etag === baseline?.etag && formBaseline?.yaml === baseline?.yaml
    ? syncedYaml
    : formBaseline?.yaml
}

/** Form apply on entity lists and in the Config Center. Recompute the preview on edits. */
export function useApplyConfig(options: UseApplyConfigOptions) {
  const { getWorkingYaml, getSavedYaml, markSaved, validationErrors, validationWarnings } = options
  const { t } = useTranslation()
  const workingConfig = useConfigStore((s) => s.workingConfig)
  const etag = useConfigStore((s) => s.workingETag)
  const beforeYaml = useConfigStore((s) => s.savedYaml ?? s.getSavedYaml()) ?? getSavedYaml()
  const source = useConfigDraftStore(formSource) ?? beforeYaml
  const patched = useMemo(() => {
    if (!workingConfig) return null
    return source && source !== beforeYaml
      ? patchConfigSource(source, workingConfig)
      : getWorkingYaml()
  }, [source, beforeYaml, workingConfig, getWorkingYaml])
  const regeneratedFrom = patched === null && workingConfig && source ? source : undefined
  const afterYaml = patched ?? (workingConfig ? dumpConfigYaml(workingConfig) : '')
  const getFormYaml = () =>
    useConfigStore.getState().workingConfig === workingConfig &&
    (formSource(useConfigDraftStore.getState()) ?? beforeYaml) === source
      ? afterYaml || null
      : null
  const blocked = useConfigStore(isSeedBlocked)
  const { dialogProps, setOpen } = useConfigPut({
    source: 'form',
    beforeYaml,
    afterYaml,
    etag,
    blocked,
    validationErrors,
    validationWarnings,
    isCurrent: () => {
      const draft = useConfigStore.getState()
      return (
        !isSeedBlocked(draft) &&
        draft.workingETag === etag &&
        getFormYaml() === afterYaml &&
        (draft.savedYaml ?? getSavedYaml()) === beforeYaml
      )
    },
    onApplied: (yaml, version, receipt) => {
      const editor = useConfigDraftStore.getState()
      markSaved(version, workingConfig, yaml)
      // Only a verified patch includes the synchronized editor's original text.
      if (
        patched !== null &&
        editor.yaml === source &&
        editor.baseline?.etag === etag &&
        editor.syncedYaml === source &&
        !useConfigStore.getState().dirty
      ) {
        const baseline = { yaml, etag: version }
        useConfigDraftStore.setState({ yaml, syncedYaml: yaml, baseline, formBaseline: baseline })
      }
      const unsaved = receipt?.persistence === 'failed' || receipt?.persistence === 'no-path'
      pushToast({
        kind: unsaved ? 'error' : 'success',
        title: t('config.reloadSuccess'),
        description: unsaved ? t('configReceipt.unsaved') : undefined,
      })
    },
  })
  return {
    open: dialogProps.open,
    setOpen,
    openDialog: () => setOpen(true),
    applyError: dialogProps.applyError,
    dialogProps: { ...dialogProps, regeneratedFrom },
    getFormYaml,
    isPending: dialogProps.applying,
  }
}
