/**
 * lib/aiEgress.ts — where model traffic is allowed to go, and what went there.
 *
 * The assistant talks to a user-configured endpoint, which may be outside the
 * plant network. Two facts must be knowable before and after a task:
 *   - is this endpoint local (loopback/private) or external?
 *   - when we sent something, to which host, how large, and which evidence?
 *
 * Only metadata is recorded; the payload and the answer are never stored here.
 */

const ALLOWED_HOSTS_KEY = 'corec_ai_allowed_hosts'
const EGRESS_LOG_KEY = 'corec_ai_egress'
const MAX_LOG_ENTRIES = 50

export interface EndpointClass {
  host: string
  /** True when the host is neither loopback nor a private network address. */
  external: boolean
}

/** classifyEndpoint splits a provider base URL into host + locality. */
export function classifyEndpoint(baseUrl: string): EndpointClass {
  let host = baseUrl
  try {
    host = new URL(baseUrl).hostname
  } catch {
    // A malformed URL is treated as external: failing closed on "is this safe"
    // is the only defensible default.
  }
  return { host, external: !isLocalHost(host) }
}

function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0') return true
  if (/^127\./.test(h)) return true
  if (/^10\./.test(h)) return true
  if (/^192\.168\./.test(h)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true
  if (/^169\.254\./.test(h)) return true
  if (/\.local$/.test(h)) return true
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true // IPv6 unique-local
  if (/^fe80:/.test(h)) return true // IPv6 link-local
  return false
}

function readHosts(): string[] {
  try {
    const raw = localStorage.getItem(ALLOWED_HOSTS_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : []
  } catch {
    return []
  }
}

/** Hosts the operator has explicitly approved for external traffic. */
export function loadAllowedHosts(): string[] {
  return readHosts()
}

export function isHostAllowed(host: string): boolean {
  return readHosts().includes(host)
}

/** Records an explicit approval for one host; it survives reloads. */
export function allowHost(host: string): void {
  const hosts = readHosts()
  if (!hosts.includes(host)) {
    localStorage.setItem(ALLOWED_HOSTS_KEY, JSON.stringify([...hosts, host]))
  }
}

export interface EgressEntry {
  at: string
  host: string
  kind: string
  /** Request size in bytes; the payload itself is not kept. */
  bytes: number
  /** Evidence ids the request carried, so a later audit can say what it was about. */
  evidenceIds: string[]
  status: 'sent' | 'failed'
}

/** Appends one call record, keeping the log bounded. */
export function recordEgress(entry: EgressEntry): void {
  try {
    const raw = localStorage.getItem(EGRESS_LOG_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    const log = Array.isArray(parsed) ? (parsed as EgressEntry[]) : []
    const next = [entry, ...log].slice(0, MAX_LOG_ENTRIES)
    localStorage.setItem(EGRESS_LOG_KEY, JSON.stringify(next))
  } catch {
    // A full or unavailable localStorage must not fail the diagnosis itself.
  }
}

export function loadEgressLog(): EgressEntry[] {
  try {
    const raw = localStorage.getItem(EGRESS_LOG_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? (parsed as EgressEntry[]) : []
  } catch {
    return []
  }
}
