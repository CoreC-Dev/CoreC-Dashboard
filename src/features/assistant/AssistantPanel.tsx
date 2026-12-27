/**
 * features/assistant/AssistantPanel.tsx - the chat surface.
 *
 * Mounted by the App layer inside a /corec/:id/* scope where an active
 * connection exists (apiRequest reads it).
 *
 * Layout: the shell's assistant button opens a right-side Sheet (Radix Dialog,
 * focus-trapped for a11y); the same form factor on desktop and mobile.
 *
 * Presentation only: the turn loop, the step budget and the write confirmation
 * live in useAssistant/runtime, so this file cannot widen what the assistant is
 * allowed to do.
 */
import { Bot, Loader2, Send, Square, Trash2 } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams } from 'react-router-dom'
import { WriteConfirmation } from '@/components/admin/WriteConfirmation'
import { WriteHistoryLink } from '@/components/admin/WriteHistoryLink'
import { ExternalConfirm } from '@/components/ai/ExternalConfirm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import type { ConfirmRequest } from '@/features/assistant/runtime'
import { useToolReceipts } from '@/features/assistant/toolReceipts'
import { useAssistant } from '@/features/assistant/useAssistant'
import { useAssistantSettings } from '@/stores/assistantStore'
import type { AssistantProvider } from '@/types/assistant'

/** Confirmation card for one pending write-class tool call. */
const ConfirmCard: React.FC<{
  pending: ConfirmRequest | null
  answerConfirm: (ok: boolean) => void
}> = ({ pending, answerConfirm }) => {
  const { t } = useTranslation()
  if (!pending) return null
  if (pending.command)
    return (
      <WriteConfirmation
        command={pending.command}
        onCancel={() => answerConfirm(false)}
        onConfirm={() => answerConfirm(true)}
      />
    )
  return (
    <div className="banner-enter mx-3 mb-2 rounded-xl border border-border bg-muted/40 px-3 py-2 space-y-2 max-h-[45dvh] overflow-y-auto [overflow-wrap:anywhere]">
      <p className="text-xs font-medium" role="status">
        {t('assistant.confirm.title', { tool: pending.tool.name })}
      </p>
      <p className="text-xs">{pending.target}</p>
      <p className="text-xs text-muted-foreground">
        {t(`assistant.confirm.${pending.tool.name}`, { defaultValue: pending.tool.description })}
      </p>
      <pre className="text-[11px] font-mono overflow-x-auto rounded-lg bg-card px-2 py-1">
        {JSON.stringify(pending.review ?? pending.args, null, 2)}
      </pre>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => answerConfirm(false)}>
          {t('assistant.confirm.decline')}
        </Button>
        <Button size="sm" variant="destructive" onClick={() => answerConfirm(true)}>
          {t('assistant.confirm.approve')}
        </Button>
      </div>
    </div>
  )
}

function Receipts() {
  const { t } = useTranslation()
  const receipts = useToolReceipts()
  if (!receipts.length) return null
  return (
    <section
      className="border-t p-3 max-h-[25dvh] overflow-y-auto shrink-0 text-xs [overflow-wrap:anywhere]"
      aria-label={t('assistant.receipts')}
    >
      <h3 className="font-semibold">{t('assistant.receipts')}</h3>
      <p className="text-muted-foreground">{t('assistant.stopNotice')}</p>
      <ol aria-live="polite" className="divide-y">
        {receipts.map((receipt) => (
          <li className="py-2" key={receipt.id}>
            <span className="font-mono">{receipt.name}</span> ·{' '}
            <strong>{t(`assistant.receipt.${receipt.status}`)}</strong>
            <p>{receipt.summary}</p>
            <p className="text-muted-foreground">
              {new Date(receipt.time).toLocaleString()} · {receipt.target} {receipt.requestId}
            </p>
            {receipt.partial && <strong>{t('assistant.partial')}</strong>}
            {receipt.detail && (
              <details>
                <summary className="cursor-pointer py-1.5">{t('assistant.details')}</summary>
                <pre className="whitespace-pre-wrap break-all">{receipt.detail}</pre>
              </details>
            )}
            {receipt.status === 'unknown' && <p>{t('assistant.verifyUnknown')}</p>}
            {receipt.command && receipt.requestId && <WriteHistoryLink command={receipt.command} />}
          </li>
        ))}
      </ol>
    </section>
  )
}

/** The conversation body: transcript, streaming draft, error and composer. */
const Conversation: React.FC<{
  provider: AssistantProvider
  allowWrite: boolean
  instanceId?: string
  onClose?: () => void
}> = ({ provider, allowWrite, instanceId, onClose }) => {
  const { t } = useTranslation()
  const {
    text,
    setText,
    entries,
    draft,
    streaming,
    error,
    pending,
    pendingEgress,
    send,
    stop,
    reset,
    answerConfirm,
    answerEgress,
  } = useAssistant(provider, allowWrite, instanceId)
  const submit = () => {
    if (!text.trim() || streaming || pending) return
    void send(text)
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
        <div className="flex items-center gap-2">
          <Bot className="w-4 h-4" />
          <span className="font-semibold text-sm">{t('assistant.title')}</span>
        </div>
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs text-muted-foreground font-mono truncate" title={provider.model}>
            {provider.model}
          </span>
          <Button size="icon" variant="ghost" onClick={reset} aria-label={t('assistant.clear')}>
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
          {onClose && (
            <Button size="sm" variant="outline" onClick={onClose}>
              {t('assistant.close')}
            </Button>
          )}
        </div>
      </header>

      <ScrollArea className="flex-1 min-h-0">
        <div className="px-3 py-3 space-y-3 [overflow-wrap:anywhere]">
          {entries.length === 0 && (
            <p className="text-sm text-muted-foreground">{t('assistant.intro')}</p>
          )}
          {entries.map((entry, idx) => (
            <div key={idx} className="space-y-1">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                {entry.role === 'user' ? t('assistant.you') : t('assistant.model')}
              </p>
              {entry.unverified && !entry.controlReceipt && (
                <p className="text-xs font-semibold">{t('assistant.unverified')}</p>
              )}
              <p className="text-sm whitespace-pre-wrap">
                {entry.controlReceipt ? t('assistant.controlReceipt') : entry.text}
              </p>
              {entry.truncated && (
                <p className="text-xs text-muted-foreground">{t('assistant.truncated')}</p>
              )}
            </div>
          ))}
          {streaming && draft && (
            <div className="space-y-1">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                {t('assistant.model')}
              </p>
              <p className="text-xs font-semibold">{t('assistant.unverified')}</p>
              <p className="text-sm whitespace-pre-wrap">{draft}</p>
            </div>
          )}
          {streaming && !draft && (
            <p className="text-[11px] text-muted-foreground flex items-center gap-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              {t('assistant.thinking')}
            </p>
          )}
        </div>
      </ScrollArea>

      <Receipts />
      {error && (
        <p
          role="alert"
          className="banner-enter mx-3 mb-2 max-h-24 overflow-y-auto rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      )}

      <ConfirmCard pending={pending} answerConfirm={answerConfirm} />
      {pendingEgress ? (
        <div className="mx-3 mb-2 space-y-2 max-h-[50dvh] overflow-y-auto">
          <ExternalConfirm
            {...pendingEgress}
            onApprove={answerEgress}
            onCancel={() => answerEgress(false)}
          />
          <Link className="text-xs underline" to="/settings">
            {t('assistant.settingsLink')}
          </Link>
        </div>
      ) : null}

      <footer className="border-t border-border p-3 flex items-center gap-2 shrink-0">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault()
              submit()
            }
          }}
          disabled={streaming || Boolean(pending)}
          placeholder={t('assistant.placeholder')}
          aria-label={t('assistant.placeholder')}
          className="h-8 text-xs"
        />
        {streaming ? (
          <Button variant="outline" size="icon" onClick={stop} aria-label={t('assistant.stop')}>
            <Square className="icon-morph w-4 h-4" />
          </Button>
        ) : (
          <Button
            size="icon"
            onClick={submit}
            disabled={!text.trim() || Boolean(pending)}
            aria-label={t('assistant.send')}
          >
            <Send className="icon-morph w-4 h-4" />
          </Button>
        )}
      </footer>
    </div>
  )
}

/** No-provider placeholder, reusing the same header as Conversation. */
const NoProvider: React.FC<{ onClose?: () => void }> = ({ onClose }) => {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col h-full min-h-0">
      <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
        <div className="flex items-center gap-2">
          <Bot className="w-4 h-4" />
          <span className="font-semibold text-sm">{t('assistant.title')}</span>
        </div>
        {onClose && (
          <Button size="sm" variant="outline" onClick={onClose}>
            {t('assistant.close')}
          </Button>
        )}
      </header>
      <p className="text-sm text-muted-foreground px-4 py-6">{t('assistant.noProvider')}</p>
      <Link to="/settings" className="mx-4 underline">
        {t('assistant.settingsLink')}
      </Link>
      <Receipts />
    </div>
  )
}

/**
 * AssistantPanel owns the open/close affordance and renders the conversation
 * inside a Sheet.
 */
export const AssistantPanel: React.FC = () => {
  const { t } = useTranslation()
  const { id: instanceId } = useParams<{ id: string }>()
  const { provider, allowWrite, siteAllowWrite, setSiteAllowWrite } = useAssistantSettings()
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label={t('assistant.open')}
        title={t('assistant.open')}
        className="flex shrink-0 max-w-full items-center gap-1.5 rounded-xl px-2 h-11"
      >
        <Bot className="size-5 shrink-0" />
        <span className="truncate text-xs">{t('assistant.launcher')}</span>
      </Button>

      <Sheet open={open} onOpenChange={setOpen}>
        {open && (
          <SheetContent side="right" className="w-full sm:w-[26rem] p-0 flex flex-col">
            <SheetTitle className="sr-only">{t('assistant.title')}</SheetTitle>
            <div className="flex-1 min-h-0 flex flex-col">
              {provider && allowWrite && (
                <label className="flex items-start gap-2 px-4 pt-3 pr-10 text-xs">
                  <input
                    type="checkbox"
                    checked={siteAllowWrite}
                    onChange={(event) => setSiteAllowWrite(event.target.checked)}
                  />
                  <span>
                    {t('modelPolicy.siteWrite')} · {instanceId}
                    <span className="block text-muted-foreground">
                      {t('modelPolicy.siteWriteHelp')}
                    </span>
                  </span>
                </label>
              )}
              {provider ? (
                <Conversation
                  key={instanceId}
                  provider={provider}
                  allowWrite={siteAllowWrite}
                  instanceId={instanceId}
                  onClose={() => setOpen(false)}
                />
              ) : (
                <NoProvider onClose={() => setOpen(false)} />
              )}
            </div>
          </SheetContent>
        )}
      </Sheet>
    </>
  )
}
