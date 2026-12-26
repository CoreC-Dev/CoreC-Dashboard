/**
 * DriverWizard
 *
 * Multi-step wizard for creating or editing a driver configuration.
 *   Step 1 — Driver Type: choose protocol (modbus-tcp/rtu/tls/s7/opcua/...)
 *   Step 2 — Connection: driver name + connection settings (from registry)
 *   Step 3 — Tags: manual, server file, or both
 *   Step 4 — Advanced: tags-interval
 *   Step 5 — Preview & Save: YAML preview + validation → configStore.upsertDriver
 *
 * The wizard is a Dialog (modal) triggered from DriversPage. On finish,
 * it calls configStore.upsertDriver() which merges the new/edited driver
 * into the working config. The actual PUT /configs happens separately
 * via ConfigApplyConfirmationDialog (safety gate).
 *
 * Edit mode: when `existingDriver` is provided, the form is pre-filled
 * with that driver's values and the type step is locked (changing type
 * would require a full recreate).
 */
import type React from 'react'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DriverConnectionTest } from '@/components/admin/DriverConnectionTest'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { RegistryFieldGrid } from '@/components/wizard/RegistryFieldGrid'
import { WizardDialog, type WizardStep } from '@/components/wizard/Wizard'
import { WizardContextValidationBanner } from '@/components/wizard/WizardContextValidationBanner'
import { TagListEditor } from '@/features/admin/driverWizard/TagListEditor'
import { DRIVER_TYPE_META } from '@/features/admin/driverWizard/typeMeta'
import { useResetOnOpen } from '@/hooks/useResetOnOpen'
import { cn } from '@/lib/cn'
import { dumpConfigYaml } from '@/lib/configYaml'
import { validateDriverInContext } from '@/lib/entityValidation'
import { buildDefaultSettings, getDriverFieldRegistry } from '@/lib/settingsRegistry'
import { isDriverDraftDirty } from '@/lib/wizardDirty'
import { missingRequiredSettingLabels } from '@/lib/wizardGate'
import { useConfigStore } from '@/stores/configStore'
import type { DriverConfig, DriverType } from '@/types/config'

export interface DriverWizardProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** When provided, the wizard edits this driver (type step locked). */
  existingDriver?: DriverConfig
  /** Called after the driver is upserted into configStore. */
  onSaved?: () => void
}

export const DriverWizard: React.FC<DriverWizardProps> = ({
  open,
  onOpenChange,
  existingDriver,
  onSaved,
}) => {
  const { t, i18n: i18nInst } = useTranslation()
  const upsertDriver = useConfigStore((s) => s.upsertDriver)
  const isDriverNameUnique = useConfigStore((s) => s.isDriverNameUnique)
  const workingConfig = useConfigStore((s) => s.workingConfig)
  const isEdit = !!existingDriver

  // 表单为受控 useState；步骤校验在 canProceed 门，整体校验在 configSchema.validateFullConfig。
  const [selectedType, setSelectedType] = useState<DriverType | null>(
    (existingDriver?.type as DriverType) ?? null,
  )
  const [driverName, setDriverName] = useState(existingDriver?.name ?? '')
  const [settings, setSettings] = useState<Record<string, unknown>>(existingDriver?.settings ?? {})
  const [tags, setTags] = useState(existingDriver?.tags ?? [])
  const fileId = useId()
  const initialSource = existingDriver?.['tags-file']
    ? existingDriver.tags?.length
      ? 'both'
      : 'file'
    : 'manual'
  const [source, setSource] = useState(initialSource)
  const [tagsFile, setTagsFile] = useState(existingDriver?.['tags-file'] ?? '')
  const [tagsInterval, setTagsInterval] = useState(existingDriver?.['tags-interval'] ?? '')
  const [currentStep, setCurrentStep] = useState(0)

  // Reset state when the dialog opens (especially for re-entry after close).
  useResetOnOpen(open, () => {
    setSelectedType((existingDriver?.type as DriverType) ?? null)
    setDriverName(existingDriver?.name ?? '')
    setSettings(existingDriver?.settings ?? {})
    setTags(existingDriver?.tags ?? [])
    setSource(initialSource)
    setTagsFile(existingDriver?.['tags-file'] ?? '')
    setTagsInterval(existingDriver?.['tags-interval'] ?? '')
    setCurrentStep(0)
  })

  const registry = useMemo(
    () => (selectedType ? getDriverFieldRegistry(selectedType) : undefined),
    [selectedType],
  )

  // When type changes (create mode), reset settings to defaults.
  const [lastType, setLastType] = useState(selectedType)
  if (selectedType !== lastType) {
    setLastType(selectedType)
    if (!isEdit) {
      setSettings(buildDefaultSettings(registry))
    }
  }

  const driver = useMemo<DriverConfig | null>(() => {
    if (!selectedType) return null
    return {
      name: driverName.trim() || '<driver-name>',
      type: selectedType,
      settings,
      tags: source === 'file' ? [] : tags,
      ...(source !== 'manual' && tagsFile.trim() ? { 'tags-file': tagsFile.trim() } : {}),
      ...(tagsInterval.trim() ? { 'tags-interval': tagsInterval.trim() } : {}),
    }
  }, [selectedType, driverName, settings, source, tags, tagsFile, tagsInterval])
  const previewYaml = useMemo(() => (driver ? dumpConfigYaml({ drivers: [driver] }) : ''), [driver])
  const contextValidation = useMemo(
    () => (driver && driverName.trim() ? validateDriverInContext(workingConfig, driver) : null),
    [driver, driverName, workingConfig],
  )

  const hasContextErrors = contextValidation !== null && !contextValidation.valid

  const step0Valid = selectedType !== null

  // The hint names the exact missing fields, locale-aware via Intl.ListFormat.
  const formatMissing = (fields: string[]): string =>
    new Intl.ListFormat(i18nInst.resolvedLanguage ?? 'en', { type: 'conjunction' }).format(fields)
  const step1Gate = (): boolean | { ok: false; reason: string } => {
    if (!selectedType) return true // unreachable past the type step
    const name = driverName.trim()
    if (name && !isEdit && !isDriverNameUnique(name)) {
      return { ok: false, reason: t('driverWizard.nameExists') }
    }
    const missing: string[] = []
    if (!name) missing.push(t('driverWizard.driverName'))
    missing.push(...missingRequiredSettingLabels(registry, settings).map((labelKey) => t(labelKey)))
    if (missing.length === 0) return true
    return { ok: false, reason: t('wizard.missingRequired', { fields: formatMissing(missing) }) }
  }

  const missingPath = source !== 'manual' && !tagsFile.trim()
  const step2Valid = !missingPath && (source === 'file' || tags.length > 0)

  const handleFinish = () => {
    if (!driver || !driverName.trim() || !step2Valid) return
    const ok = upsertDriver(driver)
    if (ok) {
      onOpenChange(false)
      onSaved?.()
    }
  }

  const steps: WizardStep[] = [
    {
      id: 'type',
      title: t('driverWizard.stepType'),
      subtitle: t('driverWizard.stepTypeDesc'),
      canProceed: () => step0Valid,
      render: () => (
        <div className="space-y-3">
          {isEdit && (
            <div className="rounded-md border border-status-warning/30 bg-status-warning/10 p-2 text-xs text-status-warning dark:text-status-warning">
              {t('driverWizard.typeLockedInEdit')}
            </div>
          )}
          <RadioGroup
            value={selectedType ?? ''}
            onValueChange={(v) => !isEdit && setSelectedType(v as DriverType)}
            className="grid grid-cols-2 gap-2"
          >
            {DRIVER_TYPE_META.map((meta) => (
              <label
                key={meta.type}
                htmlFor={`dtype-${meta.type}`}
                className={cn(
                  'flex items-start gap-2.5 rounded-lg border p-3 cursor-pointer transition-colors',
                  selectedType === meta.type
                    ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                    : 'border-border hover:border-primary/40 hover:bg-accent/30',
                  isEdit && meta.type !== selectedType && 'opacity-40 pointer-events-none',
                )}
              >
                <RadioGroupItem value={meta.type} id={`dtype-${meta.type}`} className="mt-0.5" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-primary">{meta.icon}</span>
                    <span className="text-sm font-medium">{meta.label}</span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">{meta.description}</p>
                </div>
              </label>
            ))}
          </RadioGroup>
        </div>
      ),
    },
    {
      id: 'connection',
      title: t('driverWizard.stepConnection'),
      subtitle: t('driverWizard.stepConnectionDesc'),
      canProceed: step1Gate,
      render: () => (
        <div className="space-y-4">
          {/* Driver name */}
          <div className="space-y-1.5">
            <Label>
              {t('driverWizard.driverName')}
              <span className="text-destructive"> *</span>
            </Label>
            <Input
              value={driverName}
              onChange={(e) => setDriverName(e.target.value)}
              placeholder="plc-modbus"
              disabled={isEdit}
            />
            {!isEdit && driverName && !isDriverNameUnique(driverName) && (
              <p className="text-xs text-destructive">{t('driverWizard.nameExists')}</p>
            )}
            {isEdit && (
              <p className="text-xs text-muted-foreground">{t('driverWizard.nameLockedInEdit')}</p>
            )}
          </div>

          {/* Settings fields from registry */}
          {registry && (
            <div className="space-y-3">
              {registry.groups.map((group, gi) => (
                <div key={gi} className={cn('space-y-2.5', group.advanced && 'pt-2 border-t')}>
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                      {t(group.label)}
                    </span>
                    {group.advanced && (
                      <span className="text-xs text-muted-foreground/60">
                        ({t('wizard.optional')})
                      </span>
                    )}
                  </div>
                  <RegistryFieldGrid
                    fields={group.fields}
                    settings={settings}
                    onChange={(key, val) => setSettings((prev) => ({ ...prev, [key]: val }))}
                  />
                </div>
              ))}
            </div>
          )}

          {/* Optional connectivity probe against the current type+settings.
              Purely auxiliary — it does not gate this step's canProceed. */}
          <DriverConnectionTest
            type={selectedType}
            settings={settings}
            name={driverName.trim() || undefined}
          />
        </div>
      ),
    },
    {
      id: 'tags',
      title: t('driverWizard.stepTags'),
      subtitle: t('driverWizard.stepTagsDesc'),
      canProceed: () =>
        step2Valid
          ? true
          : {
              ok: false as const,
              reason: missingPath ? t('driverWizard.pathRequired') : t('wizard.tagsRequired'),
            },
      render: () => (
        <div className="space-y-3">
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t('driverWizard.source')}</legend>
            <div className="flex flex-wrap gap-3">
              {(['manual', 'file', 'both'] as const).map((option) => (
                <label key={option} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name={fileId}
                    value={option}
                    checked={source === option}
                    onChange={() => setSource(option)}
                  />
                  {t(`driverWizard.${option}`)}
                </label>
              ))}
            </div>
          </fieldset>
          {source !== 'manual' && (
            <div className="space-y-1.5">
              <Label htmlFor={fileId}>{t('driverWizard.tagsFile')}</Label>
              <Input
                id={fileId}
                required
                aria-describedby={`${fileId}-help`}
                value={tagsFile}
                onChange={(e) => setTagsFile(e.target.value)}
                placeholder="./tags/plc-modbus-tags.yaml"
              />
              <p id={`${fileId}-help`} className="text-xs text-muted-foreground">
                {t('driverWizard.tagsFileHelp')}
              </p>
            </div>
          )}
          {source !== 'file' && <TagListEditor tags={tags} onChange={setTags} required={true} />}
          {((source === 'file' && tags.length > 0) || (source === 'manual' && tagsFile.trim())) && (
            <p className="text-xs text-status-warning">{t('driverWizard.sourceExcluded')}</p>
          )}
        </div>
      ),
    },
    {
      id: 'advanced',
      title: t('driverWizard.stepAdvanced'),
      subtitle: t('driverWizard.stepAdvancedDesc'),
      render: () => (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>{t('driverWizard.tagsInterval')}</Label>
            <Input
              value={tagsInterval}
              onChange={(e) => setTagsInterval(e.target.value)}
              placeholder="30s"
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground">{t('driverWizard.tagsIntervalHelp')}</p>
          </div>
        </div>
      ),
    },
    {
      id: 'preview',
      title: t('driverWizard.stepPreview'),
      subtitle: t('driverWizard.stepPreviewDesc'),
      render: () => (
        <div className="space-y-2">
          <div className="rounded-md border bg-muted/20 overflow-auto max-h-[200px]">
            <pre className="text-xs font-mono p-3 leading-relaxed">{previewYaml}</pre>
          </div>
          {contextValidation && (
            <WizardContextValidationBanner contextValidation={contextValidation} />
          )}
        </div>
      ),
    },
  ]

  return (
    <WizardDialog
      open={open}
      onOpenChange={onOpenChange}
      steps={steps}
      current={currentStep}
      onNext={(idx) => setCurrentStep(idx)}
      onPrevious={(idx) => setCurrentStep(idx)}
      onFinish={handleFinish}
      canFinish={!hasContextErrors}
      // A draft with unsaved input confirms before the wizard closes.
      isDirty={() =>
        source !== initialSource ||
        isDriverDraftDirty({
          currentStep,
          isEdit,
          existing: existingDriver,
          selectedType,
          driverName,
          settings,
          tags,
          tagsFile,
          tagsInterval,
        })
      }
      dialogTitle={isEdit ? t('driverWizard.editTitle') : t('driverWizard.createTitle')}
      previewNode={
        <pre className="text-xs font-mono whitespace-pre-wrap text-muted-foreground">
          {previewYaml}
        </pre>
      }
    />
  )
}
