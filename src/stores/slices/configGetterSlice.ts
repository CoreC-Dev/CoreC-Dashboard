import { patchConfigSource } from '@/lib/configDraftYaml'
import {
  dumpConfigYaml,
  findDerivedTag,
  findDriver,
  findRule,
  findRuleGroup,
  findRuleProvider,
  findTransport,
  isDerivedTagNameUnique,
  isDriverNameUnique,
  isRuleGroupNameUnique,
  isRuleNameUnique,
  isRuleProviderNameUnique,
  isTransportNameUnique,
} from '@/lib/configYaml'
import type { ConfigStoreState } from '@/stores/configStore'

/** Derived-getter keys of the config store (the type-level slice). */
export type GetterSlice = Pick<
  ConfigStoreState,
  | 'getWorkingYaml'
  | 'getSavedYaml'
  | 'findDriver'
  | 'findTransport'
  | 'findRule'
  | 'findRuleProvider'
  | 'findRuleGroup'
  | 'findDerivedTag'
  | 'isDriverNameUnique'
  | 'isTransportNameUnique'
  | 'isRuleNameUnique'
  | 'isRuleProviderNameUnique'
  | 'isRuleGroupNameUnique'
  | 'isDerivedTagNameUnique'
>

export function createGetterSlice(
  _set: (partial: Partial<ConfigStoreState>) => void,
  get: () => ConfigStoreState,
): GetterSlice {
  return {
    getWorkingYaml: () => {
      const { workingConfig, savedYaml } = get()
      if (!workingConfig) return null
      return savedYaml == null
        ? dumpConfigYaml(workingConfig)
        : patchConfigSource(savedYaml, workingConfig)
    },

    getSavedYaml: () => {
      const { savedConfig, savedYaml } = get()
      if (!savedConfig) return null
      return savedYaml ?? dumpConfigYaml(savedConfig)
    },

    findDriver: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return undefined
      return findDriver(workingConfig, name)
    },

    findTransport: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return undefined
      return findTransport(workingConfig, name)
    },

    findRule: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return undefined
      return findRule(workingConfig, name)
    },

    findRuleProvider: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return undefined
      return findRuleProvider(workingConfig, name)
    },

    findRuleGroup: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return undefined
      return findRuleGroup(workingConfig, name)
    },

    isDriverNameUnique: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return true
      return isDriverNameUnique(workingConfig, name)
    },

    isTransportNameUnique: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return true
      return isTransportNameUnique(workingConfig, name)
    },

    isRuleNameUnique: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return true
      return isRuleNameUnique(workingConfig, name)
    },

    isRuleProviderNameUnique: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return true
      return isRuleProviderNameUnique(workingConfig, name)
    },

    isRuleGroupNameUnique: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return true
      return isRuleGroupNameUnique(workingConfig, name)
    },

    findDerivedTag: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return undefined
      return findDerivedTag(workingConfig, name)
    },

    isDerivedTagNameUnique: (name: string) => {
      const { workingConfig } = get()
      if (!workingConfig) return true
      return isDerivedTagNameUnique(workingConfig, name)
    },
  }
}
