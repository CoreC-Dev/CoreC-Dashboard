import { Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { type HeaderRow, headerIssue } from '@/lib/httpHeaders'

export function HttpHeadersEditor({
  rows,
  onChange,
}: {
  rows: HeaderRow[]
  onChange: (next: HeaderRow[]) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const [touched, setTouched] = useState<number[]>([])
  return (
    <fieldset className="col-span-full min-w-0 space-y-2">
      <legend className="text-xs font-medium">{t('settings.headers')}</legend>
      <p className="text-xs text-muted-foreground">{t('settings.headersHelp')}</p>
      {rows.map(([key, value], index) => {
        const issue = (key || value || touched.includes(index)) && headerIssue(rows, index)
        const errorId = `${id}-${index}`
        const update = (entry: HeaderRow) =>
          onChange(rows.map((row, i) => (i === index ? entry : row)))
        return (
          <div
            key={index}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]"
          >
            <Input
              aria-label={t('settings.headerName', { number: index + 1 })}
              placeholder="Accept"
              value={key}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={!!issue && issue !== 'settings.headerMultiline'}
              aria-describedby={issue ? errorId : undefined}
              onBlur={() =>
                setTouched((previous) =>
                  previous.includes(index) ? previous : [...previous, index],
                )
              }
              onChange={(e) => update([e.target.value, value])}
            />
            <Input
              className="col-start-1 sm:col-start-auto"
              aria-label={t('settings.headerValue', { number: index + 1 })}
              placeholder="text/plain, application/json"
              value={value}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={issue === 'settings.headerMultiline'}
              aria-describedby={issue ? errorId : undefined}
              onChange={(e) => update([key, e.target.value])}
            />
            <Button
              type="button"
              className="col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto"
              size="icon"
              variant="ghost"
              aria-label={t('settings.headerRemove', { number: index + 1 })}
              onClick={() => {
                setTouched([])
                onChange(rows.filter((_, i) => i !== index))
              }}
            >
              <Trash2 className="size-4" />
            </Button>
            {issue && (
              <p id={errorId} role="alert" className="col-span-full text-xs text-destructive">
                {t(issue)}
              </p>
            )}
          </div>
        )
      })}
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onChange([...rows, ['', '']])}
      >
        <Plus className="mr-1 size-4" />
        {t('settings.headerAdd')}
      </Button>
    </fieldset>
  )
}
