import { z } from 'zod'

export type HeaderRow = [string, string]
const rowSchema = z.array(z.tuple([z.string(), z.string()]))

// A draft keeps incomplete and duplicate names as rows, never as object keys.
export function headerRows(value: unknown): HeaderRow[] {
  if (value === undefined || value === null || value === '') return []
  if (Array.isArray(value)) {
    const parsed = rowSchema.safeParse(value)
    return parsed.success ? parsed.data : [['', JSON.stringify(value)]]
  }
  if (typeof value === 'object') return Object.entries(value).map(([k, v]) => [k, String(v)])
  return [['', String(value)]]
}

export function headerIssue(rows: HeaderRow[], index: number) {
  const row = rows[index]
  if (!row) return null
  const [name, value] = row
  if (
    !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
    ['__proto__', 'prototype', 'constructor'].includes(name)
  )
    return 'settings.headerInvalid'
  if (rows.some(([key], i) => i !== index && key.toLowerCase() === name.toLowerCase())) {
    return 'settings.headerDuplicate'
  }
  if (/[\r\n]/.test(value)) return 'settings.headerMultiline'
  return null
}

export function headerMap(rows: HeaderRow[]): Record<string, string> | null {
  if (rows.some((_, i) => headerIssue(rows, i))) return null
  return Object.fromEntries(rows)
}

// Entity detail drafts store each field as a string, including the row array.
export function decodeHeaderRows(raw?: string): HeaderRow[] {
  return raw ? headerRows(JSON.parse(raw)) : []
}
