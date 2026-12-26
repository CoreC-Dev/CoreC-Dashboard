import { zodResolver } from '@hookform/resolvers/zod'
import { Eye, EyeOff } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Controller, useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { type ConnectionTestResult, probeConnection } from '@/api/connectionProbe'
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
import { ProbeSummary } from '@/features/home/ProbeSummary'
import { DEFAULT_COREC_URL } from '@/lib/constants'
import { validInstanceUrl } from '@/lib/instanceImport'
import { PROBE_ERROR_I18N_KEYS } from '@/stores/instanceStore'
import type { CoreCInstance } from '@/types/models'

const instanceSchema = (t: (key: string) => string) =>
  z.object({
    name: z.string().trim(),
    baseUrl: z
      .string()
      .trim()
      .min(1, t('instances.urlRequired'))
      .refine(validInstanceUrl, t('instances.urlInvalid')),
    secret: z.string().trim().min(8, t('instances.secretMin')),
    useProxy: z.enum(['auto', 'proxy', 'direct']),
    color: z.string(),
    notes: z.string(),
    tags: z.string(),
  })

type Fields = z.infer<ReturnType<typeof instanceSchema>>
export interface InstanceDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  instance?: CoreCInstance
  onSubmit: (
    data: Pick<
      CoreCInstance,
      'name' | 'baseUrl' | 'secret' | 'useProxy' | 'color' | 'notes' | 'tags' | 'connectLater'
    >,
    verified?: CoreCInstance['lastKnownInfo'],
  ) => void
}

const INSTANCE_COLORS = [
  { value: '', labelKey: 'instances.colorDefault' },
  { value: '#3b82f6', labelKey: 'instances.colorBlue' },
  { value: '#10b981', labelKey: 'instances.colorGreen' },
  { value: '#f59e0b', labelKey: 'instances.colorAmber' },
  { value: '#ef4444', labelKey: 'instances.colorRed' },
  { value: '#8b5cf6', labelKey: 'instances.colorPurple' },
  { value: '#ec4899', labelKey: 'instances.colorPink' },
]

export function InstanceDialog(props: InstanceDialogProps) {
  return props.open ? <InstanceForm key={props.instance?.id} {...props} /> : null
}

function InstanceForm({ instance, onOpenChange, onSubmit }: InstanceDialogProps) {
  const { t } = useTranslation()
  const id = useId()
  const [showSecret, setShowSecret] = useState(false)
  const [result, setResult] = useState<ConnectionTestResult>()
  const [testing, setTesting] = useState(false)
  const request = useRef<AbortController | null>(null)
  const resolver = useMemo(() => zodResolver(instanceSchema(t)), [t])
  const {
    register,
    control,
    formState: { errors },
    handleSubmit,
    watch,
    getValues,
    setValue,
  } = useForm<Fields>({
    resolver,
    defaultValues: {
      name: instance?.name ?? '',
      baseUrl: instance?.baseUrl ?? DEFAULT_COREC_URL,
      secret: instance?.secret ?? '',
      useProxy: instance?.useProxy ?? 'auto',
      color: instance?.color ?? '',
      notes: instance?.notes ?? '',
      tags: instance?.tags?.join(', ') ?? '',
    },
  })
  const suggested = useRef('')
  useEffect(() => {
    const sub = watch((_values, { name }) => {
      if (name !== 'baseUrl' && name !== 'secret' && name !== 'useProxy') return
      request.current?.abort()
      setTesting(false)
      setResult(undefined)
      if (suggested.current && getValues('name') === suggested.current) setValue('name', '')
      suggested.current = ''
    })
    return () => {
      request.current?.abort()
      sub.unsubscribe()
    }
  }, [watch, getValues, setValue])

  const submit = (action: 'test' | 'connect' | 'save') => (event: React.SyntheticEvent) => {
    // Claim this attempt before async validation, not just before fetch.
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    return handleSubmit(async (data) => {
      if (controller.signal.aborted) return
      const baseUrl = data.baseUrl.replace(/\/+$/, '')
      const host = new URL(baseUrl).host
      let info: CoreCInstance['lastKnownInfo']
      if (action !== 'save') {
        setTesting(true)
        setResult(undefined)
        const response = await probeConnection(
          { baseUrl, secret: data.secret, useProxy: data.useProxy },
          controller.signal,
          true,
        )
        if (controller.signal.aborted) return
        setTesting(false)
        setResult(response)
        if (!response.ok) return
        info = response.info
        if (!getValues('name').trim()) {
          const label = info.name?.trim()
          suggested.current = label ? `${label} · ${host}` : host
          setValue('name', suggested.current)
        }
        if (action === 'test') return
      }
      const latest = getValues()
      const saved = {
        name: latest.name.trim() || host,
        baseUrl,
        secret: data.secret,
        useProxy: data.useProxy,
        color: latest.color || undefined,
        notes: latest.notes || undefined,
        tags: latest.tags
          ? [
              ...new Set(
                latest.tags
                  .split(',')
                  .map((v) => v.trim())
                  .filter(Boolean),
              ),
            ]
          : undefined,
        connectLater: action === 'save',
      }
      if (info) onSubmit(saved, info)
      else onSubmit(saved)
      onOpenChange(false)
    })(event)
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px] gap-3 max-h-[calc(100dvh-2rem)] [overflow-wrap:anywhere]">
        <DialogHeader className="pr-6">
          <DialogTitle>{t(instance ? 'instances.editTitle' : 'instances.addTitle')}</DialogTitle>
          <DialogDescription>{t('instances.addDesc')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit('connect')} noValidate className="min-w-0 space-y-3 text-sm">
          <div className="space-y-1">
            <label htmlFor={`${id}-url`}>{t('instances.serverUrl')}</label>
            <Input
              id={`${id}-url`}
              placeholder="http://127.0.0.1:9090"
              inputMode="url"
              required
              aria-invalid={!!errors.baseUrl}
              aria-describedby={errors.baseUrl ? `${id}-url-error` : undefined}
              {...register('baseUrl')}
            />
            {errors.baseUrl && (
              <p role="alert" id={`${id}-url-error`} className="text-status-error">
                {errors.baseUrl.message}
              </p>
            )}
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-key`}>{t('instances.secretToken')}</label>
            <div className="relative">
              <Controller
                name="secret"
                control={control}
                render={({ field }) => (
                  <Input
                    {...field}
                    id={`${id}-key`}
                    name="corec-api-secret"
                    type={showSecret ? 'text' : 'password'}
                    required
                    placeholder="********"
                    autoComplete="off"
                    data-1p-ignore
                    spellCheck={false}
                    className="pr-11"
                    aria-invalid={!!errors.secret}
                    aria-describedby={`${id}-hint ${id}-storage${errors.secret ? ` ${id}-error` : ''}`}
                  />
                )}
              />
              <button
                type="button"
                className="absolute right-0 inset-y-0 w-10 rounded-md grid place-items-center focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setShowSecret((current) => !current)}
                aria-label={t(showSecret ? 'instances.hideSecret' : 'instances.showSecret')}
              >
                {showSecret ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {errors.secret && (
              <p role="alert" id={`${id}-error`} className="text-status-error">
                {errors.secret.message}
              </p>
            )}
            <p id={`${id}-hint`} className="text-xs text-muted-foreground">
              {t('instances.secretHint')}
            </p>
            <p id={`${id}-storage`} className="text-xs text-muted-foreground">
              {t('instances.secretStorageNote')}
            </p>
          </div>
          <div className="space-y-1">
            <label htmlFor={`${id}-name`}>
              {t('instances.name')} · {t('wizard.optional')}
            </label>
            <Input
              id={`${id}-name`}
              placeholder={t('instances.namePlaceholder')}
              {...register('name')}
            />
          </div>
          <details className="space-y-2">
            <summary className="cursor-pointer py-1 font-medium">
              {t('instances.advanced')} ·{' '}
              {t(
                {
                  auto: 'instances.proxyModeAuto',
                  proxy: 'instances.proxyModeProxy',
                  direct: 'instances.proxyModeDirect',
                }[watch('useProxy')],
              )}
            </summary>
            <label className="block" htmlFor={`${id}-mode`}>
              {t('instances.proxyMode')}
            </label>
            <select
              className="w-full min-h-10 rounded-md border border-border bg-card px-2"
              id={`${id}-mode`}
              aria-describedby={`${id}-mode-help`}
              {...register('useProxy')}
            >
              <option value="auto">{t('instances.proxyModeAuto')}</option>
              <option value="proxy">{t('instances.proxyModeProxy')}</option>
              <option value="direct">{t('instances.proxyModeDirect')}</option>
            </select>
            <p id={`${id}-mode-help`} className="text-xs text-muted-foreground">
              {t('instances.proxyModeHint')}
            </p>
            <fieldset className="min-w-0">
              <legend>{t('instances.color')}</legend>
              <div className="flex flex-wrap gap-2 pt-2">
                {INSTANCE_COLORS.map((color) => (
                  <button
                    key={color.value}
                    type="button"
                    aria-pressed={watch('color') === color.value}
                    onClick={() => setValue('color', color.value)}
                    title={t(color.labelKey)}
                    aria-label={t(color.labelKey)}
                    className="size-8 rounded-full border-2 border-transparent aria-pressed:border-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    style={{ backgroundColor: color.value || 'var(--muted)' }}
                  />
                ))}
              </div>
            </fieldset>
            <label className="block" htmlFor={`${id}-tags`}>
              {t('instances.tags')}
            </label>
            <Input
              id={`${id}-tags`}
              {...register('tags')}
              placeholder={t('instances.tagsPlaceholder')}
            />
            <label className="block" htmlFor={`${id}-notes`}>
              {t('instances.notes')}
            </label>
            <Textarea
              id={`${id}-notes`}
              {...register('notes')}
              placeholder={t('instances.notesPlaceholder')}
            />
          </details>
          <div role="status" aria-live="polite">
            {testing && t('instances.testRunning')}
            {result &&
              (result.ok ? (
                <ProbeSummary info={result.info} />
              ) : (
                <p className="text-status-error">{t(PROBE_ERROR_I18N_KEYS[result.kind])}</p>
              ))}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="submit" className="w-full" disabled={testing}>
              {t(instance ? 'common.save' : 'instances.connectAdd')}
            </Button>
            <Button type="button" variant="outline" disabled={testing} onClick={submit('test')}>
              {t('instances.testConnection')}
            </Button>
            <Button type="button" variant="outline" onClick={submit('save')}>
              {t('instances.saveLater')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
