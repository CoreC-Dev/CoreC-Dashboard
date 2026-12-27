import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { DATA_TYPES } from '@/types/config'
import { type RuleCaseDraft, ruleCaseSchema } from '@/types/ruleCases'
import { parseRulePreviewJson } from '@/types/rulePreview'

export const trialButton = 'h-auto min-h-11 max-w-full whitespace-normal py-2 px-3'
export const choice = 'block w-full min-w-0 min-h-11 rounded-md border bg-background px-1 text-base'
export const qualities = ['common.good', 'common.bad', 'common.uncertain'] as const

const textFields = ['name', 'driver', 'device', 'group', 'tag', 'timestamp'] as const

function fields({ name, point }: RuleCaseDraft) {
  return {
    name: name ?? '',
    driver: point.driver,
    device: point.device ?? '',
    group: point.group ?? '',
    tag: point.tag,
    type: point.type,
    value: JSON.stringify(point.value),
    quality: String(point.quality),
    timestamp: point.timestamp,
    metadata: point.metadata ? JSON.stringify(point.metadata) : '',
    is_stale: point.is_stale === undefined ? '' : String(point.is_stale),
  }
}

type Field = keyof ReturnType<typeof fields>

export function RuleCasesEditor({
  sample,
  title,
  apply,
  close,
}: {
  sample: RuleCaseDraft
  title: string
  apply: (updated: RuleCaseDraft) => void
  close: () => void
}) {
  const { t } = useTranslation()
  const prefix = useId()
  const form = useRef<HTMLFormElement>(null)
  const [input, setInput] = useState(() => fields(sample))
  const [invalid, setInvalid] = useState<Field>()
  const id = (field: Field) => `${prefix}-${field}`
  const control = (field: Field) => ({
    name: field,
    id: id(field),
    value: input[field],
    'aria-invalid': invalid === field,
    'aria-describedby':
      [field === 'value' && `${prefix}-hint`, invalid === field && `${prefix}-error`]
        .filter(Boolean)
        .join(' ') || undefined,
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
    ) => {
      setInput({ ...input, [field]: event.target.value })
      setInvalid(undefined)
    },
  })
  function reject(field: Field) {
    setInvalid(field)
    const node = form.current?.elements.namedItem(field)
    if (node instanceof HTMLElement) node.focus()
  }
  function submit() {
    let value: unknown
    let metadata: unknown
    try {
      // Parse the field on its own first so a comma cannot inject a second property.
      value = JSON.parse(input.value)
      parseRulePreviewJson(`{"type":${JSON.stringify(input.type)},"value":${input.value}}`)
    } catch {
      return reject('value')
    }
    try {
      if (input.metadata) metadata = parseRulePreviewJson(input.metadata)
    } catch {
      return reject('metadata')
    }
    const { name, driver, device, group, tag, timestamp, type, quality, is_stale } = input
    const parsed = ruleCaseSchema.safeParse({
      name: name || undefined,
      expected: sample.expected,
      point: {
        driver,
        device: device || undefined,
        group: group || undefined,
        tag,
        timestamp,
        type,
        value,
        quality: Number(quality),
        metadata,
        is_stale: is_stale === '' ? undefined : is_stale === 'true',
      },
    })
    if (!parsed.success) {
      const field = parsed.error.issues[0].path.at(-1)
      return reject(
        typeof field === 'string' && Object.hasOwn(input, field) ? (field as Field) : 'value',
      )
    }
    apply(parsed.data)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent onPointerDownOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('aiRules.invalidField')}</DialogDescription>
        </DialogHeader>
        <form
          ref={form}
          aria-label={title}
          noValidate
          className="space-y-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault()
            event.stopPropagation()
            submit()
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {textFields.map((field) => (
              <div className="min-w-0" key={field}>
                <label htmlFor={id(field)}>{t(`common.${field}`)}</label>
                <Input
                  {...control(field)}
                  required={['driver', 'tag', 'timestamp'].includes(field)}
                  className="min-h-11 text-base"
                />
              </div>
            ))}
            <div>
              <label htmlFor={id('type')}>{t('common.type')}</label>
              <select {...control('type')} className={choice}>
                {DATA_TYPES.map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={id('quality')}>{t('common.quality')}</label>
              <select {...control('quality')} className={choice}>
                {qualities.map((key, q) => (
                  <option key={key} value={q}>
                    {q} · {t(key)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor={id('value')}>{t('common.value')}</label>
            <Textarea
              {...control('value')}
              required
              rows={2}
              className="min-h-16 font-mono text-base"
            />
            <p id={`${prefix}-hint`} className="text-muted-foreground">
              {t('aiRules.valueHelp', { type: input.type })}
            </p>
          </div>
          <div>
            <label htmlFor={id('metadata')}>{t('aiRules.metadata')}</label>
            <Textarea {...control('metadata')} rows={1} className="min-h-11 font-mono text-base" />
          </div>
          <div>
            <label htmlFor={id('is_stale')}>{t('common.stale')}</label>
            <select {...control('is_stale')} className={choice}>
              <option value="">{t('common.none')}</option>
              <option value="false">{t('common.fresh')}</option>
              <option value="true">{t('common.stale')}</option>
            </select>
          </div>
          {invalid && (
            <p id={`${prefix}-error`} role="alert" className="text-destructive">
              {invalid === 'value'
                ? t('aiRules.invalidValue', { type: input.type })
                : invalid === 'timestamp'
                  ? t('aiRules.invalidTime')
                  : invalid === 'metadata'
                    ? t('aiRules.invalidMetadata')
                    : t('aiRules.invalidField')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className={trialButton}>
              {t('aiRules.apply')}
            </Button>
            <Button type="button" variant="outline" className={trialButton} onClick={close}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
