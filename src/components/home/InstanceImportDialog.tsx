import { Upload } from 'lucide-react'
import type React from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/cn'
import { planInstanceImport } from '@/lib/instanceImport'
import { useInstanceStore } from '@/stores/instanceStore'

/**
 * Import dialog for CoreC instance configs — drag & drop, file browse and
 * paste, one behavior for every entry point.
 *
 * Outcome classification: the store's importInstances returns
 * {added, skipped, invalid, parseError}; each story gets its own copy — a
 * clean import shows a brief green confirmation and auto-closes, anything
 * mixed keeps the dialog open so the breakdown stays readable.
 */
type ImportFeedback = {
  /** success: entries were added; partial: some/all entries skipped or invalid; error: nothing imported */
  tone: 'success' | 'partial' | 'error'
  message: string
}

const FEEDBACK_TONE_CLASS: Record<ImportFeedback['tone'], string> = {
  success: 'text-status-running',
  partial: 'text-status-warning',
  error: 'text-status-error',
}

/** How long a clean success stays visible before the dialog closes. */
const IMPORT_SUCCESS_CLOSE_MS = 1500

interface InstanceImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const InstanceImportDialog: React.FC<InstanceImportDialogProps> = (props) =>
  props.open ? <ImportSession {...props} /> : null

function ImportSession({ open, onOpenChange }: InstanceImportDialogProps) {
  const { t } = useTranslation()
  const importInstances = useInstanceStore((s) => s.importInstances)

  const id = useId()
  const readerRef = useRef<FileReader | null>(null)
  const instances = useInstanceStore((s) => s.instances)
  const [text, setText] = useState('')
  const { result, preview } = useMemo(() => planInstanceImport(text, instances), [text, instances])
  const [feedback, setFeedback] = useState<ImportFeedback | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const successCloseTimer = useRef<number | null>(null)

  const clearImportTimer = () => {
    if (successCloseTimer.current !== null) {
      window.clearTimeout(successCloseTimer.current)
      successCloseTimer.current = null
    }
  }

  // Never leak the pending success-close timer past unmount: the unmount
  // cleanup reads the ref directly (no per-render closure).
  useEffect(
    () => () => {
      readerRef.current?.abort()
      if (successCloseTimer.current !== null) window.clearTimeout(successCloseTimer.current)
    },
    [],
  )

  const handleOpenChange = (next: boolean) => {
    clearImportTimer()
    onOpenChange(next)
  }

  const handleImport = () => {
    clearImportTimer()
    const result = importInstances(text, 'merge')
    if (result.parseError) {
      // The payload itself was unusable (not JSON / not an array / forbidden
      // keys).
      setFeedback({ tone: 'error', message: t('instances.importInvalid') })
      return
    }
    if (result.added > 0 && result.skipped === 0 && result.invalid === 0) {
      // Clean import: show a brief confirmation, then close the dialog.
      setFeedback({
        tone: 'success',
        message: t('instances.importSuccess', { added: result.added }),
      })
      successCloseTimer.current = window.setTimeout(
        () => handleOpenChange(false),
        IMPORT_SUCCESS_CLOSE_MS,
      )
      return
    }
    if (result.added > 0 || (result.skipped > 0 && result.invalid > 0)) {
      setFeedback({
        tone: 'partial',
        message: t('instances.importPartial', {
          added: result.added,
          skipped: result.skipped,
          invalid: result.invalid,
        }),
      })
      return
    }
    if (result.skipped > 0) {
      setFeedback({
        tone: 'partial',
        message: t('instances.importAllSkipped', { skipped: result.skipped }),
      })
      return
    }
    if (result.invalid > 0) {
      // Valid JSON array, but every entry failed per-entry validation.
      setFeedback({ tone: 'error', message: t('instances.importInvalid') })
      return
    }
    // Valid JSON, empty array — nothing happened, nothing to complain about.
    setFeedback({
      tone: 'partial',
      message: t('instances.importResult', { added: 0, skipped: 0 }),
    })
  }

  const handleFileRead = (file: File) => {
    clearImportTimer()
    readerRef.current?.abort()
    setFeedback(null)
    setText('')
    const reader = new FileReader()
    readerRef.current = reader
    reader.onload = () => {
      setText(typeof reader.result === 'string' ? reader.result : '')
    }
    reader.onerror = () => {
      setFeedback({
        tone: 'error',
        message: t('instances.importFileError', { error: reader.error?.message ?? '' }),
      })
    }
    reader.readAsText(file)
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files[0]
    if (file) handleFileRead(file)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{t('instances.importTitle')}</DialogTitle>
          <DialogDescription>{t('instances.importDesc')}</DialogDescription>
        </DialogHeader>
        {/* Drop zone + file browse */}
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={`w-full cursor-pointer rounded-md border-2 border-dashed p-4 text-center [&>*]:pointer-events-none ${dragOver ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/50'}`}
        >
          <Upload className="w-5 h-5 mx-auto mb-1.5 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{t('instances.importDrop')}</p>
          <p className="text-xs text-primary font-medium mt-1">{t('instances.importBrowse')}</p>
        </button>
        <input
          aria-label={t('instances.importBrowse')}
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) handleFileRead(f)
            e.target.value = ''
          }}
        />
        {/* Paste textarea */}
        <label htmlFor={id} className="text-xs text-muted-foreground">
          {t('instances.importOrPaste')}
        </label>
        <textarea
          id={id}
          spellCheck={false}
          className="w-full h-32 rounded-md border border-border bg-background px-3 py-2 text-xs font-mono resize-none focus:outline-none focus:ring-2 focus:ring-primary"
          aria-describedby={!feedback && !result.parseError ? `${id}-preview` : undefined}
          placeholder='[{"id":"inst_...","name":"...","baseUrl":"...","secret":"..."}]'
          value={text}
          onChange={(e) => {
            clearImportTimer()
            readerRef.current?.abort()
            setFeedback(null)
            setText(e.target.value)
          }}
        />
        {!feedback && !result.parseError && (
          <div id={`${id}-preview`} className="space-y-1 text-sm" aria-live="polite">
            <p>{t('instances.importPreview', { ...result, ...preview })}</p>
            <p>{t('instances.importModes', preview)}</p>
          </div>
        )}
        {feedback && (
          <p role="status" className={cn('text-sm', FEEDBACK_TONE_CLASS[feedback.tone])}>
            {feedback.message}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button onClick={handleImport} disabled={!text.trim()}>
            {t('instances.import')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
