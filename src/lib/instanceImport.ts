import { z } from 'zod'
import type { CoreCInstance } from '@/types/models'

export function validInstanceUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return /^https?:\/\//.test(value) && !url.username && !url.password && !/[?#\s\\]/.test(value)
  } catch {
    return false
  }
}

const forbidden = new Set(['__proto__', 'constructor', 'prototype'])
const instanceSchema = z.object({
  id: z
    .string()
    .regex(/^[\w-]+$/)
    .refine((id) => !forbidden.has(id)),
  name: z.string().trim().min(1),
  baseUrl: z.string().trim().refine(validInstanceUrl),
  secret: z.string().trim().default(''),
  useProxy: z.enum(['auto', 'proxy', 'direct']).optional(),
  color: z.string().optional(),
  notes: z.string().optional(),
  tags: z.array(z.string()).optional(),
  createdAt: z.string().optional(),
  sortOrder: z.number().optional(),
  connectLater: z.boolean().optional(),
})

export interface ImportResult {
  added: number
  skipped: number
  invalid: number
  parseError: boolean
}

/** Preview and commit share the same non-overwriting merge and validation. */
export function planInstanceImport(text: string, existing: CoreCInstance[]) {
  const next = [...existing]
  const result: ImportResult = { added: 0, skipped: 0, invalid: 0, parseError: false }
  const preview = { missing: 0, differentMode: 0, direct: 0, proxy: 0, auto: 0 }
  let raw: unknown[]
  try {
    raw = JSON.parse(text, (key, value) => {
      if (forbidden.has(key)) throw new Error('Forbidden key')
      return value
    })
    if (!Array.isArray(raw)) throw new Error('Not an array')
  } catch {
    result.parseError = true
    return { result, preview, next }
  }
  const ids = new Map(existing.map((item) => [item.id, item]))
  const names = new Map(existing.map((item) => [item.name, item]))
  let max = existing.reduce((max, item) => Math.max(max, item.sortOrder), 0)
  for (const value of raw) {
    const parsed = instanceSchema.safeParse(value)
    if (!parsed.success) {
      result.invalid++
      continue
    }
    const item = parsed.data
    const conflict = ids.get(item.id) ?? names.get(item.name)
    const mode = item.useProxy ?? 'auto'
    if (conflict) {
      result.skipped++
      if (mode !== (conflict.useProxy ?? 'auto')) preview.differentMode++
      continue
    }
    if (!item.secret) preview.missing++
    preview[mode]++
    const instance = {
      ...item,
      createdAt: item.createdAt ?? new Date().toISOString(),
      sortOrder: item.sortOrder ?? max + 1,
    }
    max = Math.max(max, instance.sortOrder)
    next.push(instance)
    ids.set(item.id, instance)
    names.set(item.name, instance)
    result.added++
  }
  return { result, preview, next }
}
