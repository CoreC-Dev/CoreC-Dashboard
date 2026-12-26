import { Slot } from '@radix-ui/react-slot'
import { Database, Gauge } from 'lucide-react'
import type React from 'react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { RestartBadge } from '@/components/admin/DetailPageParts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import type { GlobalConfig } from '@/types/config'
import { LOG_FORMATS, LOG_LEVELS } from '@/types/config'

interface FieldRowProps {
  controlId?: string
  label: string
  help?: string
  required?: boolean
  restartRequired?: boolean
  children: React.ReactNode
}

export const FieldRow: React.FC<FieldRowProps> = ({
  controlId,
  label,
  help,
  required,
  restartRequired,
  children,
}) => {
  const { t } = useTranslation()
  const autoId = useId()
  const id = controlId ?? autoId
  const helpId = help ? `${id}-help` : undefined
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Label htmlFor={id} className="text-xs font-medium">
          {label}
          {required && <span className="text-destructive"> *</span>}
        </Label>
        <RestartBadge show={restartRequired ?? false} label={t('globalConfig.restartRequired')} />
      </div>
      {controlId ? (
        children
      ) : (
        <Slot id={id} aria-describedby={helpId}>
          {children}
        </Slot>
      )}
      {help && (
        <p id={helpId} className="text-xs text-muted-foreground leading-snug">
          {help}
        </p>
      )}
    </div>
  )
}

export const SectionHeader: React.FC<{
  icon: React.ReactNode
  labelKey: string
  restart?: boolean
}> = ({ icon, labelKey, restart }) => {
  const { t } = useTranslation()
  return (
    <div className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
      {icon}
      {t(labelKey)}
      {restart && <RestartBadge label={t('globalConfig.restartRequired')} />}
    </div>
  )
}

export const sectionGridCls =
  'grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-muted/30 border border-border'
export const detailsGridCls =
  'grid grid-cols-2 sm:grid-cols-3 gap-3 p-3 mt-2 rounded-lg bg-muted/20 border border-border/30'

export const LoggingSection: React.FC<{
  global: GlobalConfig
  update: (path: string, value: unknown) => void
}> = ({ global, update }) => {
  const { t } = useTranslation()
  const id = useId()
  return (
    <div className="space-y-3">
      <SectionHeader
        icon={<Gauge className="w-3.5 h-3.5" />}
        labelKey="globalConfig.sectionLogging"
      />
      <div className={sectionGridCls}>
        <FieldRow
          controlId={`${id}-level`}
          label={t('globalConfig.logLevel')}
          help={t('globalConfig.logLevelHelp')}
        >
          <Select
            value={(global['log-level'] as string) ?? 'info'}
            onValueChange={(v) => update('log-level', v)}
          >
            <SelectTrigger
              id={`${id}-level`}
              aria-describedby={`${id}-level-help`}
              className="h-8 text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOG_LEVELS.map((lvl) => (
                <SelectItem key={lvl} value={lvl} className="text-xs font-mono">
                  {lvl}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldRow>

        <FieldRow
          controlId={`${id}-format`}
          label={t('globalConfig.logFormat')}
          help={t('globalConfig.logFormatHelp')}
        >
          <Select
            value={(global['log-format'] as string) || 'text'}
            onValueChange={(v) => update('log-format', v)}
          >
            <SelectTrigger
              id={`${id}-format`}
              aria-describedby={`${id}-format-help`}
              className="h-8 text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOG_FORMATS.map((fmt) => (
                <SelectItem key={fmt} value={fmt} className="text-xs font-mono">
                  {fmt}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldRow>
      </div>
    </div>
  )
}

export const BufferSection: React.FC<{
  buffer: NonNullable<GlobalConfig['buffer']>
  update: (path: string, value: unknown) => void
}> = ({ buffer, update }) => {
  const { t } = useTranslation()
  const id = useId()
  return (
    <div className="space-y-3">
      <SectionHeader
        icon={<Database className="w-3.5 h-3.5" />}
        labelKey="globalConfig.sectionBuffer"
        restart
      />
      <div className={sectionGridCls}>
        <FieldRow
          controlId={`${id}-enabled`}
          label={t('globalConfig.bufferEnabled')}
          help={t('globalConfig.bufferEnabledHelp')}
          restartRequired
        >
          <div className="flex items-center gap-2 h-8">
            <Switch
              id={`${id}-enabled`}
              aria-describedby={`${id}-enabled-help`}
              checked={buffer.enabled ?? false}
              onCheckedChange={(v) =>
                !v && buffer.required
                  ? update('buffer', { ...buffer, enabled: false, required: false })
                  : update('buffer.enabled', v)
              }
            />
            <span className="text-xs text-muted-foreground">
              {(buffer.enabled as boolean) ? t('common.enabled') : t('common.disabled')}
            </span>
          </div>
        </FieldRow>

        <FieldRow
          controlId={`${id}-required`}
          label={t('globalConfig.bufferRequired')}
          help={t('globalConfig.bufferRequiredHelp')}
          restartRequired
        >
          <div className="flex items-center gap-2 h-8">
            <Switch
              id={`${id}-required`}
              aria-describedby={`${id}-required-help`}
              checked={buffer.required ?? false}
              disabled={!buffer.enabled && !buffer.required}
              onCheckedChange={(v) => update('buffer.required', v)}
            />
            <span className="text-xs text-muted-foreground">
              {buffer.required ? t('common.enabled') : t('common.disabled')}
            </span>
          </div>
        </FieldRow>

        <FieldRow
          controlId={`${id}-size`}
          label={t('globalConfig.bufferMaxSize')}
          help={t('globalConfig.bufferMaxSizeHelp')}
          restartRequired
        >
          <Input
            id={`${id}-size`}
            aria-describedby={`${id}-size-help`}
            type="number"
            value={buffer['max-size'] ?? ''}
            onChange={(e) =>
              update('buffer.max-size', e.target.value ? Number(e.target.value) : undefined)
            }
            placeholder="10000"
            min={10}
            className="h-8 text-xs font-mono w-28"
          />
        </FieldRow>

        <FieldRow
          controlId={`${id}-path`}
          label={t('globalConfig.bufferPath')}
          help={t('globalConfig.bufferPathHelp')}
          required={(buffer.enabled as boolean) ?? false}
          restartRequired
        >
          <Input
            id={`${id}-path`}
            aria-describedby={`${id}-path-help`}
            required={buffer.enabled}
            value={buffer.path ?? ''}
            onChange={(e) => update('buffer.path', e.target.value || undefined)}
            placeholder="/var/lib/corec/buffer"
            className="h-8 text-xs font-mono"
          />
        </FieldRow>
      </div>
    </div>
  )
}
