import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getActiveConnection, getConnectionGeneration } from '@/api/activeConnection'
import { ApiError } from '@/api/client'
import { validateConfigs } from '@/api/endpoints'
import { isConfigConflict, useConfigConflict } from '@/hooks/useConfigConflict'
import type { ValidateConfigResponse } from '@/types/configDocument'

export interface ConfigPreview {
  generation: number
  instanceId?: string
}

export function captureConfigPreview(): ConfigPreview {
  return { generation: getConnectionGeneration(), instanceId: getActiveConnection()?.instanceId }
}

export interface ConfigPreflight {
  state: 'checking' | 'ready' | 'unsupported' | 'error'
  instanceId?: string
  etag?: string
  restart?: string[]
  envMaterialization?: boolean
}

interface Candidate {
  preview: ConfigPreview | null
  beforeYaml: string | null
  afterYaml: string
  etag?: string
  blocked?: string
}

interface Verdict {
  candidate: Candidate
  result?: ValidateConfigResponse
  error?: unknown
  submittedAt: number
}

/** A verdict authorizes only the submitted bytes, base document and opening session.
 * Never cache secret-bearing YAML in query keys or reuse a previous opening's check. */
export function useConfigPreflight(
  { preview, beforeYaml, afterYaml, etag, blocked }: Candidate,
  mutation: { error: unknown; submittedAt: number; isPending: boolean },
) {
  const { t } = useTranslation()
  const [verdict, setVerdict] = useState<Verdict>()
  const targetChanged = !!preview && preview.generation !== getConnectionGeneration()
  const problem = targetChanged ? t('applyDialog.targetChanged') : blocked
  const candidate = useMemo(
    () => ({ preview, beforeYaml, afterYaml, etag, blocked: problem }),
    [preview, beforeYaml, afterYaml, etag, problem],
  )
  const checked = candidate === verdict?.candidate ? verdict : undefined
  const conflict = useConfigConflict({
    error: targetChanged ? undefined : (mutation.error ?? checked?.error),
    submittedAt:
      !mutation.error && checked && isConfigConflict(checked.error)
        ? checked.submittedAt
        : mutation.submittedAt,
  })
  const unsupported =
    checked?.error instanceof ApiError && [404, 501].includes(checked.error.status)
  const result = checked?.result
  const invalid = !!checked && !unsupported && !result?.valid
  const preflight: ConfigPreflight = {
    state:
      problem || invalid || conflict.active
        ? 'error'
        : !checked
          ? 'checking'
          : unsupported
            ? 'unsupported'
            : 'ready',
    etag,
    instanceId: preview?.instanceId,
    restart: result?.restart_required === null ? [] : result?.restart_required,
    envMaterialization: result?.env_materialization,
  }

  useEffect(() => {
    const { preview, afterYaml, etag, blocked } = candidate
    if (!preview) {
      setVerdict(undefined)
      return
    }
    if (blocked || !afterYaml.trim() || preview.generation !== getConnectionGeneration()) return
    let cancelled = false
    const submittedAt = Date.now()
    void validateConfigs(afterYaml, etag).then(
      (result) => {
        if (!cancelled) setVerdict({ candidate, result, submittedAt })
      },
      (error: unknown) => {
        if (!cancelled) setVerdict({ candidate, error, submittedAt })
      },
    )
    return () => {
      cancelled = true
    }
  }, [candidate])

  // Reject stale event closures, a double click before React re-renders, and
  // callbacks retained after unmount. A failed write requires fresh review.
  const current = useRef<Candidate | null>(null)
  useLayoutEffect(() => {
    current.current = candidate
    return () => {
      current.current = null
    }
  }, [candidate])
  const claim = () => {
    if (
      !preview ||
      preview.generation !== getConnectionGeneration() ||
      current.current !== candidate ||
      (preflight.state !== 'ready' && preflight.state !== 'unsupported') ||
      mutation.error ||
      mutation.isPending
    )
      return false
    current.current = null
    return true
  }
  const error = mutation.error ?? checked?.error
  const applyError =
    problem ||
    (conflict.active
      ? conflict.message
      : invalid || mutation.error
        ? result?.error || (error instanceof Error ? error.message : t('config.reloadFailed'))
        : undefined)

  return {
    claim,
    conflict,
    props: {
      open: !!preview,
      beforeYaml: conflict.yaml ?? beforeYaml,
      afterYaml,
      preflight,
      applyError,
      applying: mutation.isPending,
      conflict: conflict.active,
      validationWarnings: result?.warnings ?? [],
    },
  }
}
