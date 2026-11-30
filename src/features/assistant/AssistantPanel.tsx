/**
 * features/assistant/AssistantPanel.tsx - the chat surface.
 *
 * Mounted by the App layer inside a /corec/:id/* scope where an active
 * connection exists (apiRequest reads it).
 *
 * Layout: a floating button opens a right-side Sheet (Radix Dialog,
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
import { ExternalConfirm } from '@/components/ai/ExternalConfirm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import type { PendingConfirm } from '@/features/assistant/useAssistant'
import { useAssistant } from '@/features/assistant/useAssistant'
import { taskDataCategories } from '@/lib/aiEgress'
import { useAssistantSettings } from '@/stores/assistantStore'
import type { AssistantProvider } from '@/types/assistant'

/** Confirmation card for one pending write-class tool call. */
const ConfirmCard: React.FC<{
  pending: PendingConfirm | null
  answerConfirm: (ok: boolean) => void
}> = ({ pending, answerConfirm }) => {
  const { t } = useTranslation()
  if (!pending) return null
  return (
    <div className="mx-3 mb-2 rounded-xl border border-border bg-muted/40 px-3 py-2 space-y-2">
      <p className="text-xs font-medium">
        {t('assistant.confirm.title', { tool: pending.toolName })}
      </p>
      <p className="text-xs text-muted-foreground">{pending.description}</p>
      <pre className="text-[11px] font-mono overflow-x-auto rounded-lg bg-card px-2 py-1">
        {JSON.stringify(pending.args, null, 2)}
      </pre>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => answerConfirm(true)}>
          {t('assistant.confirm.approve')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => answerConfirm(false)}>
          {t('assistant.confirm.decline')}
        </Button>
      </div>
    </div>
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
  const [text, setText] = useState('')

  const submit = () => {
    if (!text.trim() || streaming || pending) return
    void send(text)
    setText('')
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border shrink-0">
        <div className="flex items-center gap-2">
          <Bot className="w-4 h-4" />
          <span className="font-semibold text-sm">{t('assistant.title')}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground font-mono">{provider.model}</span>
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
        <div className="px-3 py-3 space-y-3">
          {entries.length === 0 && (
            <p className="text-sm text-muted-foreground">{t('assistant.intro')}</p>
          )}
          {entries.map((entry, idx) => (
            <div key={idx} className="space-y-1">
              <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                {entry.role === 'user' ? t('assistant.you') : t('assistant.model')}
              </p>
              <p className="text-sm whitespace-pre-wrap">{entry.text}</p>
              {entry.tools?.map((tool, j) => (
                <div
                  key={`${idx}-${j}`}
                  className="rounded-lg border border-border bg-muted/30 px-2 py-1 text-[11px] font-mono"
                >
                  <span className="font-semibold">{tool.name}</span>
                  <span
                    className={tool.failed ? 'ml-2 text-destructive' : 'ml-2 text-muted-foreground'}
                  >
                    {tool.summary}
                  </span>
                </div>
              ))}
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

      {error && (
        <p className="mx-3 mb-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}

      <ConfirmCard pending={pending} answerConfirm={answerConfirm} />
      {pendingEgress ? (
        <div className="mx-3 mb-2 space-y-2">
          <ExternalConfirm
            host={pendingEgress.host}
            bytes={pendingEgress.bytes}
            categories={taskDataCategories('assistant-chat')}
            onApprove={() => answerEgress(true)}
            onCancel={() => answerEgress(false)}
          />
          <Link className="text-xs underline" to="/settings">
            {t('aiTask.assistantManageHost')}
          </Link>
        </div>
      ) : null}

      <footer className="border-t border-border p-3 flex items-center gap-2 shrink-0">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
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
            <Square className="w-4 h-4" />
          </Button>
        ) : (
          <Button
            size="icon"
            onClick={submit}
            disabled={!text.trim() || Boolean(pending)}
            aria-label={t('assistant.send')}
          >
            <Send className="w-4 h-4" />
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
  const { provider, allowWrite } = useAssistantSettings()
  const [open, setOpen] = useState(false)

  return (
    <>
      {/* Closed-state entry point: a floating round button on the right edge,
          opening the Sheet. */}
      <Button
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label={t('assistant.open')}
        className="flex fixed right-3 top-1/2 z-30 items-center gap-1 rounded-full px-3 py-2 shadow-lg"
      >
        <Bot className="w-4 h-4" />
      </Button>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:w-[26rem] p-0 flex flex-col">
          <SheetTitle className="sr-only">{t('assistant.title')}</SheetTitle>
          <div className="flex-1 min-h-0 flex flex-col">
            {provider ? (
              <Conversation
                key={instanceId}
                provider={provider}
                allowWrite={allowWrite}
                instanceId={instanceId}
                onClose={() => setOpen(false)}
              />
            ) : (
              <NoProvider onClose={() => setOpen(false)} />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
