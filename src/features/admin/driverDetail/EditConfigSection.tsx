import type React from 'react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { EntityEditConfigCard } from '@/components/admin/DetailPageParts'
import { ConfigApplyConfirmationDialog } from '@/components/wizard/ConfigApplyConfirmationDialog'
import { useEntityEditConfig } from '@/hooks/useEntityEditConfig'
import { registryToEditFields } from '@/lib/registryAdapter'
import { DRIVER_TOPLEVEL_FIELDS, getDriverFieldRegistry } from '@/lib/settingsRegistry'
import type { DriverStatus } from '@/types/models'

export const DriverEditConfigSection: React.FC<{ driver: DriverStatus }> = ({ driver }) => {
  const { t } = useTranslation()
  const fields = useMemo(
    () => registryToEditFields(getDriverFieldRegistry(driver.type), DRIVER_TOPLEVEL_FIELDS),
    [driver.type],
  )
  const edit = useEntityEditConfig({
    section: 'drivers',
    entityName: driver.name,
    entityType: driver.type,
    fields,
    successKey: 'drivers.editConfig.reloadSuccess',
  })

  return (
    <>
      <EntityEditConfigCard
        edit={edit}
        fields={fields}
        fieldIdPrefix="driver-field-"
        labelFor={(f) => t(f.labelKey)}
        labels={{
          title: t('drivers.editConfig.title'),
          description: t('drivers.editConfig.description'),
          toggleAriaLabel: t('drivers.editConfig.toggle'),
          unsupportedMessage: t('drivers.editConfig.unsupportedProtocol'),
          yamlPreviewLabel: t('drivers.editConfig.yamlPreview'),
          reloadingLabel: t('drivers.editConfig.reloading'),
          reloadButtonLabel: t('drivers.editConfig.previewAndReload'),
          savedSecretPlaceholder: t('drivers.editConfig.savedSecret'),
          showSecretAriaLabel: t('drivers.editConfig.showSecret'),
          hideSecretAriaLabel: t('drivers.editConfig.hideSecret'),
        }}
      />
      <ConfigApplyConfirmationDialog {...edit.dialogProps} />
    </>
  )
}
