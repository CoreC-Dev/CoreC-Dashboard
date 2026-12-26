import * as SelectPrimitive from '@radix-ui/react-select'
import { ChevronDown, Moon, Sun } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'
import { Select, SelectContent, SelectItem } from '@/components/ui/select'
import { cn } from '@/lib/cn'
import { THEME_I18N_KEYS, THEME_VARIANTS, useThemeStore } from '@/stores/themeStore'

interface ThemeSelectorProps {
  /** Effective collapsed state (false on mobile — drawer shows full text). */
  eff: boolean
}

/** Commit a consistent palette in one frame, acknowledge the change on the trigger. */
export const ThemeSelector: React.FC<ThemeSelectorProps> = ({ eff }) => {
  const { t } = useTranslation()
  const { theme, resolvedTheme, setTheme } = useThemeStore()

  return (
    <Select value={theme} onValueChange={(value) => setTheme(value as typeof theme)}>
      <SelectPrimitive.Trigger asChild>
        <button
          type="button"
          className={cn(
            'pressable grid place-items-center text-muted-foreground hover:text-foreground hover:bg-muted',
            eff
              ? 'w-9 h-9 rounded-full'
              : 'w-full h-11 rounded-lg flex items-center px-2.5 gap-2.5',
          )}
          aria-label={`${t('aria.selectTheme')} — ${t(THEME_I18N_KEYS[theme])}`}
          title={t('aria.selectTheme')}
        >
          {resolvedTheme === 'dark' ? (
            <Moon className="w-[18px] h-[18px] shrink-0 icon-morph" />
          ) : (
            <Sun className="w-[18px] h-[18px] shrink-0 icon-morph" />
          )}
          {!eff && (
            <>
              <span className="text-sm font-medium truncate text-left flex-1">
                {t(THEME_I18N_KEYS[theme])}
              </span>
              <ChevronDown className="trigger-chevron w-3.5 h-3.5 text-muted-foreground shrink-0" />
            </>
          )}
        </button>
      </SelectPrimitive.Trigger>
      <SelectContent side="right" align="start" className="w-40">
        <SelectItem value="system">{t(THEME_I18N_KEYS.system)}</SelectItem>
        {THEME_VARIANTS.map((variant) => (
          <SelectItem key={variant} value={variant}>
            {t(THEME_I18N_KEYS[variant])}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
