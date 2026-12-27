import { z } from 'zod'
import { createRequestId } from '@/lib/randomId'
import { safeRead, safeSessionRead } from '@/lib/storage'
import type { AssistantProvider } from '@/types/assistant'

const PROVIDERS_KEY = 'corec_ai_providers'
const SELECTED_KEY = 'corec_ai_selected'
const SECRETS_KEY = 'corec_ai_provider_secrets'

/** The endpoint is persistent metadata, not a place for credentials. */
export function isProviderUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password &&
      !/[?#]/.test(value)
    )
  } catch {
    return false
  }
}

const secrets = z.object({
  apiKey: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
})
const provider = secrets.extend({
  id: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1),
  model: z.string().trim().min(1),
  baseUrl: z.string().trim().refine(isProviderUrl),
  timeoutMs: z.number().positive().optional(),
  persistSecrets: z.boolean().optional(),
})
const identity = provider.pick({ id: true })
const sessionEntry = secrets.extend({ id: z.string(), baseUrl: z.string() })
type SessionEntry = z.infer<typeof sessionEntry>

function readArray(raw: string | null): unknown[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed
  } catch {
    // A damaged list cannot identify a provider.
  }
  return []
}

/** Neither record owns a duplicated ID (or its session credentials). */
export function withProviderIds(list: AssistantProvider[]) {
  const counts = new Map<string, number>()
  for (const { id } of list) if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  return list.map((p) => ({
    ...p,
    id: p.id && counts.get(p.id) === 1 ? p.id : createRequestId(),
  }))
}

function writeSession(value: string | null) {
  if (value === null) sessionStorage.removeItem(SECRETS_KEY)
  else sessionStorage.setItem(SECRETS_KEY, value)
}

function persist(list: ReturnType<typeof withProviderIds>, selected: string | null) {
  const session: SessionEntry[] = []
  const metadata = list.map(({ apiKey, headers, ...p }) => {
    if (p.persistSecrets) return { ...p, apiKey, headers }
    if (apiKey || headers) session.push({ id: p.id, baseUrl: p.baseUrl, apiKey, headers })
    return p
  })
  const previousSession = sessionStorage.getItem(SECRETS_KEY)
  const previousSelection = localStorage.getItem(SELECTED_KEY)
  const nextSession = session.length ? JSON.stringify(session) : null
  // A failed metadata write must not pair the old provider with a draft key or selection.
  if (nextSession !== previousSession) writeSession(nextSession)
  try {
    if (selected !== previousSelection) saveSelectedProvider(selected)
    localStorage.setItem(PROVIDERS_KEY, JSON.stringify(metadata))
  } catch (error) {
    if (nextSession !== previousSession) writeSession(previousSession)
    if (selected !== previousSelection) saveSelectedProvider(previousSelection)
    throw error
  }
}

export function loadProviders(): AssistantProvider[] {
  const raw = readArray(safeRead(PROVIDERS_KEY))
  const rejectedIds = new Set<string>()
  const records = raw.flatMap((row) => {
    const parsed = provider.safeParse(row)
    if (parsed.success) return [parsed.data]
    // Filtering a malformed namesake must not make its ID safe to reuse.
    const id = identity.safeParse(row).data?.id
    if (id) rejectedIds.add(id)
    return []
  })
  for (const p of records) if (p.id && rejectedIds.has(p.id)) delete p.id
  const session = readArray(safeSessionRead(SECRETS_KEY)).flatMap((row) => {
    const parsed = sessionEntry.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
  const list = withProviderIds(records).map((p) => {
    if (p.persistSecrets || p.apiKey !== undefined || p.headers !== undefined) return p
    // A different tab may have edited the same provider's endpoint.
    const matches = session.filter((s) => s.id === p.id && s.baseUrl === p.baseUrl)
    return matches.length === 1 ? { ...p, ...matches[0] } : p
  })
  const migrate =
    raw.length !== records.length ||
    records.some(
      (p, i) =>
        p.id !== list[i].id ||
        (!p.persistSecrets && (p.apiKey !== undefined || p.headers !== undefined)),
    )
  if (migrate) {
    const selected = safeRead(SELECTED_KEY)
    // An ID and a legacy name must never point to different rows.
    const hasLegacyName = records.some((p) => !p.id && p.name === selected)
    const legacy = records.every((p) => !p.id) && raw.length === records.length
    const matches = list.filter((p) =>
      legacy ? p.name === selected : !hasLegacyName && p.id === selected,
    )
    try {
      persist(list, matches.length === 1 ? matches[0].id : null)
    } catch {
      // Never grant a selection on a migration that could not be committed.
      return []
    }
  }
  return list
}

export function saveProviders(
  list: AssistantProvider[],
  selectedId: string | null = safeRead(SELECTED_KEY),
): AssistantProvider[] {
  const normalized = withProviderIds(provider.array().parse(list))
  persist(normalized, normalized.some((p) => p.id === selectedId) ? selectedId : null)
  return normalized
}

export function loadSelectedProvider(): AssistantProvider | null {
  const list = loadProviders()
  const id = safeRead(SELECTED_KEY)
  return list.find((p) => p.id === id) ?? null
}

export function saveSelectedProvider(id: string | null): void {
  if (id === null) localStorage.removeItem(SELECTED_KEY)
  else localStorage.setItem(SELECTED_KEY, id)
}
