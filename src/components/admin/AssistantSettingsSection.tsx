import type { TFunction } from 'i18next'
import { Plus, Trash2 } from 'lucide-react'
import type React from 'react'
import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { clearEgressLog, type EgressEntry, loadEgressLog, revokeModelGrants } from '@/lib/aiEgress'
import { isProviderUrl, withProviderIds } from '@/lib/assistantStorage'
import { createRequestId } from '@/lib/randomId'
import type { AssistantProvider } from '@/types/assistant'

interface Props {
  providers: AssistantProvider[]
  selected: string | null
  onChange: (providers: AssistantProvider[], selected: string | null) => void
}

function isComplete(p: AssistantProvider) {
  return p.name.trim() && p.model.trim() && isProviderUrl(p.baseUrl)
}

export const ProviderSettings: React.FC<Props> = ({ providers, selected, onChange }) => {
  const { t } = useTranslation()
  const prefix = useId()
  const [draft, setDraft] = useState(() => withProviderIds(providers))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const current = draft.some((p) => p.id === selected) ? selected : null

  const edit = (next: React.SetStateAction<typeof draft>) => {
    setDraft(next)
    setError('')
    setNotice('')
  }

  const update = (id: string, patch: Partial<AssistantProvider>) => {
    edit((rows) => rows.map((p) => (p.id === id ? { ...p, ...patch } : p)))
  }

  const add = () => edit([...draft, { id: createRequestId(), name: '', baseUrl: '', model: '' }])

  const save = (id: string | null) => {
    setNotice('')
    if (!draft.every(isComplete)) {
      setError('modelPolicy.invalidProvider')
      return
    }
    try {
      onChange(draft, id)
      setError('')
      setNotice('modelPolicy.saved')
    } catch {
      setError('modelPolicy.saveError')
    }
  }

  const remove = (id: string) => {
    // Removing a saved row must not commit unrelated edits or select a replacement.
    const remaining = providers.filter((p) => p.id !== id)
    if (remaining.length !== providers.length) {
      try {
        onChange(remaining, current === id ? null : current)
      } catch {
        setNotice('')
        setError('modelPolicy.saveError')
        return
      }
    }
    edit((rows) => rows.filter((p) => p.id !== id))
    setNotice('modelPolicy.removed')
  }

  // Even an unchanged row must save the latest committed drafts and selection.
  const actions = useRef({ update, save, remove })
  useLayoutEffect(() => {
    actions.current = { update, save, remove }
  })

  return (
    <section className="rounded-3xl squircle border border-border bg-card p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{t('assistant.settings.title')}</h2>
          <p className="text-xs text-muted-foreground mt-1">{t('assistant.settings.subtitle')}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={add}>
          <Plus className="w-3.5 h-3.5 mr-1" />
          {t('assistant.settings.add')}
        </Button>
      </div>

      {draft.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('assistant.settings.empty')}</p>
      ) : (
        <>
          <p
            id={`${prefix}-notice`}
            className="text-xs text-muted-foreground rounded-xl bg-muted/40 px-3 py-2"
          >
            {t('modelPolicy.secretNotice')}
          </p>
          {!current && <p className="text-sm">{t('modelPolicy.selectHelp')}</p>}
        </>
      )}

      {draft.map((p, idx) => (
        <ProviderRow
          key={p.id}
          provider={p}
          index={idx}
          prefix={prefix}
          selected={current === p.id}
          actions={actions}
          t={t}
        />
      ))}
      {draft.length > 0 && (
        <Button type="button" size="sm" onClick={() => save(current)}>
          {t('assistant.settings.save')}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t(error)}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {t(notice)}
        </p>
      )}
      <ModelPermissions />
    </section>
  )
}

interface ProviderRowProps {
  provider: AssistantProvider & { id: string }
  index: number
  prefix: string
  selected: boolean
  actions: React.RefObject<{
    update: (id: string, patch: Partial<AssistantProvider>) => void
    save: (id: string) => void
    remove: (id: string) => void
  }>
  t: TFunction
}

const ProviderRow = memo(function ProviderRow({
  provider: p,
  index,
  prefix,
  selected,
  actions,
  t,
}: ProviderRowProps) {
  const row = `${prefix}-${index}`
  const update = (patch: Partial<AssistantProvider>) => actions.current.update(p.id, patch)
  return (
    <fieldset className="min-w-0 rounded-2xl border border-border p-4 space-y-3">
      <legend className="sr-only">
        {p.name || t('assistant.settings.add')} · {index + 1}
      </legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${row}-name`}>{t('assistant.settings.name')}</Label>
          <Input
            id={`${row}-name`}
            required
            value={p.name}
            onChange={(e) => update({ name: e.target.value })}
            placeholder="our-vllm"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${row}-model`}>{t('assistant.settings.model')}</Label>
          <Input
            id={`${row}-model`}
            required
            value={p.model}
            onChange={(e) => update({ model: e.target.value })}
            placeholder="qwen2.5-72b-instruct"
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${row}-url`}>{t('assistant.settings.baseUrl')}</Label>
        <Input
          id={`${row}-url`}
          type="url"
          required
          aria-describedby={`${row}-url-help`}
          value={p.baseUrl}
          onChange={(e) => update({ baseUrl: e.target.value })}
          placeholder="http://10.0.0.7:8000/v1"
          className="font-mono text-xs"
        />
        <p id={`${row}-url-help`} className="text-xs text-muted-foreground">
          {t('assistant.settings.baseUrlHelp')}
        </p>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${row}-key`}>{t('assistant.settings.apiKey')}</Label>
        <Input
          id={`${row}-key`}
          type="password"
          autoComplete="off"
          aria-describedby={`${prefix}-notice`}
          value={p.apiKey ?? ''}
          onChange={(e) => update({ apiKey: e.target.value || undefined })}
          placeholder={t('assistant.settings.apiKeyOptional')}
          className="font-mono text-xs"
        />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          aria-describedby={`${prefix}-notice`}
          checked={p.persistSecrets === true}
          onChange={(e) => update({ persistSecrets: e.target.checked })}
        />
        {t('modelPolicy.remember')}
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Button
          type="button"
          variant={selected ? 'default' : 'outline'}
          size="sm"
          disabled={!isComplete(p)}
          aria-pressed={selected}
          onClick={() => actions.current.save(p.id)}
        >
          {selected ? t('assistant.settings.selected') : t('assistant.settings.select')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => actions.current.remove(p.id)}
        >
          <Trash2 className="w-3.5 h-3.5 mr-1" />
          {t('assistant.settings.remove')}
        </Button>
      </div>
    </fieldset>
  )
})

const ModelPermissions = memo(function ModelPermissions() {
  const { t } = useTranslation()
  const [log, setLog] = useState(loadEgressLog)
  const [feedback, setFeedback] = useState('')

  function reset() {
    revokeModelGrants()
    setFeedback('modelPolicy.grantsRevoked')
  }

  function clear() {
    try {
      clearEgressLog()
      setLog([])
      setFeedback('modelPolicy.logCleared')
    } catch {
      setFeedback('modelPolicy.clearError')
    }
  }

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <h3 className="text-sm font-medium">{t('modelPolicy.grants')}</h3>
      <p className="text-xs text-muted-foreground">{t('modelPolicy.grantsHelp')}</p>
      <Button type="button" variant="outline" size="sm" onClick={reset}>
        {t('modelPolicy.revokeGrants')}
      </Button>
      <h3 className="text-sm font-medium">{t('modelPolicy.log')}</h3>
      <p className="text-xs text-muted-foreground">{t('modelPolicy.logHelp')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setLog(loadEgressLog())}>
          {t('common.refresh')}
        </Button>
        {log.length > 0 && (
          <Button type="button" variant="outline" size="sm" onClick={clear}>
            {t('modelPolicy.clearLog')}
          </Button>
        )}
      </div>
      {feedback && (
        <p role="status" className="text-sm">
          {t(feedback)}
        </p>
      )}
      {log.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('modelPolicy.emptyLog')}</p>
      ) : (
        <ol className="space-y-2 max-h-96 overflow-y-auto">
          {log.map((entry, idx) => (
            <RequestRecord key={entry.requestId ?? idx} entry={entry} />
          ))}
        </ol>
      )}
    </div>
  )
})

function RequestRecord({ entry }: { entry: EgressEntry }) {
  const { t, i18n } = useTranslation()
  const {
    at,
    host,
    model,
    siteId,
    kind,
    status,
    bytes,
    categories,
    providerId,
    taskId,
    requestId,
  } = entry
  return (
    <li className="space-y-1 rounded-xl bg-muted/40 p-3 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap justify-between gap-1">
        <strong>{t(`modelPolicy.status.${status}`)}</strong>
        <time dateTime={at}>{new Date(at).toLocaleString(i18n.language)}</time>
      </div>
      <p>
        {host}
        {model && ` · ${model}`}
      </p>
      {siteId && (
        <p>
          {t('modelPolicy.site')}: {siteId}
        </p>
      )}
      <p>
        {t('modelPolicy.kind')}: {kind} · {t('aiTask.egressBytes', { bytes })}
      </p>
      {!!categories?.length && (
        <p>
          {t('aiTask.egressCategories', {
            categories: categories
              .map((k) => t(`aiTask.data.${k}`, { defaultValue: k }))
              .join(', '),
          })}
        </p>
      )}
      {(providerId || taskId || requestId) && (
        <details>
          <summary className="cursor-pointer py-1">{t('modelPolicy.identifiers')}</summary>
          {providerId && (
            <p>
              {t('modelPolicy.providerId')}: {providerId}
            </p>
          )}
          {taskId && (
            <p>
              {t('modelPolicy.taskId')}: {taskId}
            </p>
          )}
          {requestId && (
            <p>
              {t('modelPolicy.requestId')}: {requestId}
            </p>
          )}
        </details>
      )}
    </li>
  )
}
