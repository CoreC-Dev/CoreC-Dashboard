import { Send } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { WriteConfirmation } from '@/components/admin/WriteConfirmation'
import { WriteHistoryLink } from '@/components/admin/WriteHistoryLink'
import { TagQuality, TagTimestamp, TagValue } from '@/components/monitor/TagReading'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { useTagWrite } from '@/hooks/useTagWrite'

type TagWriteState = ReturnType<typeof useTagWrite>

export function TagWriteDialog({ write }: { write: TagWriteState }) {
  const { t } = useTranslation()
  const { selectedTagForWrite: point, prepared, pending, inputError, writeError, result } = write
  const id = useId()
  const composing = useRef(false)
  const origin = useRef<HTMLElement | null>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  const unknown = result?.kind === 'unknown'

  useEffect(() => {
    if (inputError) document.getElementById(id)?.focus()
    else if (writeError || result) errorRef.current?.focus()
  }, [id, inputError, writeError, result])

  return (
    <Dialog
      open={!!point}
      onOpenChange={(open) => {
        if (!open && !prepared) write.closeWrite()
      }}
    >
      <DialogContent
        className="max-w-md grid-cols-1 [overflow-wrap:anywhere]"
        onOpenAutoFocus={() => {
          origin.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          composing.current = false
          origin.current?.focus()
        }}
      >
        <DialogHeader className="pr-6">
          <DialogTitle className="flex items-center gap-2">
            <Send aria-hidden className="size-4 shrink-0 text-primary" />
            {t('tags.writeToTag')}
          </DialogTitle>
          <DialogDescription>{t('tags.writeToTagDesc')}</DialogDescription>
        </DialogHeader>
        {point && (
          <form
            noValidate
            className="min-w-0 space-y-4 text-sm"
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={() => {
              composing.current = false
            }}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                (composing.current || e.nativeEvent.isComposing || e.keyCode === 229)
              )
                e.preventDefault()
            }}
            onSubmit={(event) => {
              event.preventDefault()
              if (!composing.current && !pending && !prepared && !unknown) void write.previewWrite()
            }}
          >
            <div className="space-y-1 rounded-lg border bg-muted/50 p-3 [overflow-wrap:anywhere]">
              <div>
                {t('tags.instance')}: <bdi className="font-semibold">{write.targetLabel}</bdi>
              </div>
              <div>
                {t('common.driver')}:{' '}
                <bdi className="whitespace-pre-wrap font-mono">{point.driver}</bdi>
              </div>
              <div>
                {t('common.device')}:{' '}
                <bdi className="whitespace-pre-wrap font-mono">
                  {point.device || t('tags.noDevice')}
                </bdi>
              </div>
              <div>
                {t('common.tag')}:{' '}
                <bdi className="whitespace-pre-wrap font-mono font-bold">{point.tag}</bdi>
              </div>
              <div>
                {t('common.type')}: {point.type} · {t('tags.engineering')}
              </div>
              <div>
                {t('tags.lastReading')}: <TagValue point={point} />
              </div>
              <div>
                <TagQuality point={point} /> <TagTimestamp timestamp={point.timestamp} />
              </div>
            </div>
            <div className="space-y-1.5">
              <label htmlFor={id} className="font-semibold">
                {t('tags.newTargetValue')}
                {point.metadata?.unit && ` (${point.metadata.unit})`}
              </label>
              {point.type === 'bool' ? (
                <select
                  id={id}
                  required
                  className="block h-11 w-full rounded-md border border-input bg-card px-3"
                  value={write.writeValue}
                  disabled={!!pending || unknown}
                  aria-invalid={!!inputError}
                  aria-describedby={inputError ? `${id}-error` : undefined}
                  onChange={(event) => write.setWriteValue(event.target.value)}
                >
                  <option value="" disabled>
                    {t('common.select')}
                  </option>
                  <option value="true">{t('tags.trueValue')} (1)</option>
                  <option value="false">{t('tags.falseValue')} (0)</option>
                </select>
              ) : (
                <Input
                  id={id}
                  type="text"
                  required
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!!pending}
                  readOnly={unknown}
                  value={write.writeValue}
                  className="h-11 font-mono text-base"
                  aria-invalid={!!inputError}
                  aria-describedby={inputError ? `${id}-error` : undefined}
                  onChange={(event) => write.setWriteValue(event.target.value)}
                  placeholder={t('tags.enterValue')}
                />
              )}
              {inputError && (
                <p role="alert" id={`${id}-error`} className="text-status-error">
                  {inputError}
                </p>
              )}
            </div>
            {(writeError || result) && (
              <div
                role="alert"
                ref={errorRef}
                tabIndex={-1}
                className="space-y-2 rounded-lg border border-status-error/30 p-3 text-status-error"
              >
                {writeError && <p>{writeError}</p>}
                {result && (
                  <>
                    <p>{result.message}</p>
                    <WriteHistoryLink command={result.command} />
                  </>
                )}
              </div>
            )}
            <DialogFooter className="flex-wrap gap-2">
              <Button type="button" variant="outline" onClick={write.closeWrite}>
                {t(unknown ? 'common.close' : 'common.cancel')}
              </Button>
              {!unknown && (
                <Button
                  type="submit"
                  disabled={!!pending}
                  className="h-auto min-h-10 whitespace-normal"
                >
                  {pending ? t('common.loading') : t('write.submit')}
                </Button>
              )}
            </DialogFooter>
          </form>
        )}
        <WriteConfirmation
          command={prepared}
          current={write.current}
          pending={pending === 'sending'}
          onCancel={write.cancelPreview}
          onConfirm={write.confirmWrite}
        />
      </DialogContent>
    </Dialog>
  )
}
