import { useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { getConnectionGeneration } from '@/api/activeConnection'
import { usePatchConfig } from '@/api/hooks'
import { isConfigConflict } from '@/hooks/useConfigConflict'
import type { StatusMessage } from '@/hooks/useStatusMessage'
import { rebaseYamlLogLevel } from '@/stores/configDraftStore'
import { useConfigStore } from '@/stores/configStore'
import type { ConfigSummaryResponse } from '@/types/api'
import type { ServerConfigSnapshot } from '@/types/configDocument'

/** Runtime-only PATCH. Never substitute an invalidation read's ETag for the receipt. */
export function useLogLevelPatch({
  configData,
  setStatusMsg,
}: {
  configData?: ConfigSummaryResponse
  setStatusMsg: (msg: StatusMessage) => void
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const patchMutation = usePatchConfig()
  const pending = useRef(false)
  const currentLogLevel = configData?.global?.['log-level'] ?? 'info'
  const generation = getConnectionGeneration()
  const handleLogLevelChange = async (level: string) => {
    if (pending.current || generation !== getConnectionGeneration()) return
    const before = client.getQueryData<ServerConfigSnapshot>(['configsRaw'])
    if (!before?.etag || !before.metadata?.capabilities.includes('conditional-patch')) {
      setStatusMsg({ type: 'error', text: t('configReceipt.patchUnsupported') })
      return
    }
    if (before.etag !== useConfigStore.getState().savedETag) {
      setStatusMsg({ type: 'error', text: t('configCenter.conflict') })
      return
    }
    pending.current = true
    setStatusMsg(null)
    try {
      const receipt = await patchMutation.mutateAsync({
        'log-level': level,
        ifMatch: before.etag,
        generation,
      })
      if (generation !== getConnectionGeneration()) return
      const fresh = client.getQueryState<ServerConfigSnapshot>(['configsRaw'])
      const after = fresh?.data
      if (
        !receipt?.etag ||
        !after ||
        fresh.isInvalidated ||
        fresh.status !== 'success' ||
        !useConfigStore
          .getState()
          .applyGlobalPatch('log-level', level, { before, after, receiptETag: receipt.etag })
      ) {
        setStatusMsg({ type: 'error', text: t('configReceipt.patchUnverified') })
        return
      }
      rebaseYamlLogLevel(before, after)
      const draft = useConfigStore.getState()
      setStatusMsg(
        draft.dirty && draft.workingETag !== after.etag
          ? { type: 'error', text: t('configCenter.conflict') }
          : { type: 'success', text: t('config.logLevelUpdated', { level }) },
      )
    } catch (error) {
      if (generation !== getConnectionGeneration()) return
      setStatusMsg({
        type: 'error',
        text: isConfigConflict(error)
          ? t('configCenter.conflict')
          : t('config.logLevelUpdateFailed'),
      })
    } finally {
      pending.current = false
    }
  }
  return { currentLogLevel, handleLogLevelChange, patchMutation }
}
