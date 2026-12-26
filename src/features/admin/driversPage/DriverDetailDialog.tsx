import type React from 'react'
import { useTranslation } from 'react-i18next'
import { DriverTagValues } from '@/components/monitor/DriverTagValues'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { DriverStatus } from '@/types/models'

export const DriverDetailDialog: React.FC<{
  driver: DriverStatus
  onClose: () => void
}> = ({ driver, onClose }) => {
  const { t } = useTranslation()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[80dvh] max-w-2xl grid-cols-1 [overflow-wrap:anywhere]">
        <DialogHeader className="pr-7">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-base font-bold">
            <span>{driver.name}</span>
            <Badge variant="outline" className="font-mono text-xs">
              {driver.type}
            </Badge>
          </DialogTitle>
          <DialogDescription>{t('drivers.detailTitle')}</DialogDescription>
        </DialogHeader>
        <DriverTagValues driver={driver.name} />
      </DialogContent>
    </Dialog>
  )
}
