import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import type { StatusMessage } from '@/hooks/useStatusMessage'
import { patchConfigSource } from '@/lib/configDraftYaml'
import type { ConfigTemplate } from '@/lib/configTemplates'
import { dumpConfigYaml, parseConfigYaml } from '@/lib/configYaml'
import { hasConfigEdits } from '@/stores/configDraftStore'
import { type ConfigSnapshot, useConfigHistoryStore } from '@/stores/configHistoryStore'
import { useConfigStore } from '@/stores/configStore'

interface ConfigCenterLoadsOptions {
  stage: (text: string) => string | null
  setStatusMsg: (msg: StatusMessage) => void
  loadServer: () => void
  discardAll: () => void
  discardForm: () => void
}

type Replacement =
  | { kind: 'file'; text: string; name: string }
  | { kind: 'template'; template: ConfigTemplate }
  | { kind: 'history'; snapshot: ConfigSnapshot }
  | { kind: 'server' | 'all' | 'form' }

/** Every replacement uses the same immediate dirty check, including late file reads. */
export function useConfigCenterLoads(options: ConfigCenterLoadsOptions) {
  const { t } = useTranslation()
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false)
  const [pending, setPending] = useState<Replacement | null>(null)
  const readId = useRef(0)
  useEffect(
    () => () => {
      readId.current++
    },
    [],
  )

  const replace = (source: Replacement) => {
    let text: string
    let success: string
    switch (source.kind) {
      case 'server':
        return options.loadServer()
      case 'all':
        return options.discardAll()
      case 'form':
        return options.discardForm()
      case 'history':
        if (!useConfigHistoryStore.getState().history.includes(source.snapshot)) return
        text = source.snapshot.yaml
        success = t('config.historyLoadedIntoEditor')
        break
      case 'template': {
        const saved = useConfigStore.getState().savedConfig
        if (!saved) {
          options.setStatusMsg({ type: 'error', text: t('configCenter.applyBlockedSeed') })
          return
        }
        // A preset must not rotate credentials, open a listener, or drop TLS.
        // Keep the authored API block, including any environment references.
        try {
          const template = parseConfigYaml(source.template.yaml)
          if (saved.global?.api) {
            template.global = { ...template.global, api: saved.global.api }
          } else if (template.global) delete template.global.api
          text = patchConfigSource(source.template.yaml, template) ?? dumpConfigYaml(template)
        } catch (error) {
          options.setStatusMsg({
            type: 'error',
            text: t('config.importYamlFailed', {
              error: error instanceof Error ? error.message : String(error),
            }),
          })
          return
        }
        success = t('config.templateLoaded', { name: source.template.name })
        break
      }
      case 'file':
        text = source.text
        success = t('config.fileLoaded', { name: source.name })
        break
    }
    const error = options.stage(text)
    options.setStatusMsg(
      error
        ? { type: 'error', text: t('config.importYamlFailed', { error }) }
        : { type: 'success', text: success },
    )
  }

  const request = (source: Replacement) => {
    readId.current++
    setTemplatePickerOpen(false)
    if (hasConfigEdits()) setPending(source)
    else replace(source)
  }

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    const id = ++readId.current
    const generation = getConnectionGeneration()
    const current = () => id === readId.current && generation === getConnectionGeneration()
    const reader = new FileReader()
    reader.onload = () => {
      if (current()) request({ kind: 'file', text: String(reader.result), name: file.name })
    }
    reader.onerror = () => {
      if (current()) options.setStatusMsg({ type: 'error', text: t('config.fileLoadFailed') })
    }
    reader.readAsText(file)
  }

  return {
    templatePickerOpen,
    setTemplatePickerOpen,
    handleFileUpload,
    handleLoadTemplate: (template: ConfigTemplate) => request({ kind: 'template', template }),
    handleRestore: (snapshot: ConfigSnapshot) => {
      if (useConfigHistoryStore.getState().history.includes(snapshot))
        request({ kind: 'history', snapshot })
    },
    handleLoadFromServer: () => request({ kind: 'server' }),
    discardAll: () => request({ kind: 'all' }),
    discardForm: () => request({ kind: 'form' }),
    pendingKind: pending?.kind,
    loadConfirmOpen: !!pending,
    confirmPendingLoad: () => {
      setPending(null)
      if (pending) replace(pending)
    },
    cancelPendingLoad: () => setPending(null),
  }
}
