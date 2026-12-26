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

export interface ProviderSendInfo {
  host: string
  external: boolean
  requestBytes: number
  /** Collected from the actual request; excludes response-only and local fields. */
  categories?: string[]
  tools?: string[]
  origin?: string
}

/** A single-use grant is returned only to the waiting HTTP request. */
export type SendGrant = 'once' | undefined

/** classifyEndpoint splits a provider base URL into host + locality. */
export function classifyEndpoint(baseUrl: string): EndpointClass {
  try {
    const host = new URL(baseUrl).hostname
    const normalizedHost = host.replace(/^\[|\]$/g, '')
    if (parseIpv4(normalizedHost) && rawAuthorityHostname(baseUrl) !== normalizedHost) {
      return { host, external: true }
    }
    return { host, external: !isLocalHost(host) }
  } catch {
    // Malformed URLs must never gain local-host treatment from their text.
    return { host: baseUrl, external: true }
  }
}

function rawAuthorityHostname(input: string): string | null {
  const match = input.match(/^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i)
  if (!match) return null
  const authority = match[1].slice(match[1].lastIndexOf('@') + 1)
  if (authority.startsWith('[')) {
    const closingBracket = authority.indexOf(']')
    return closingBracket < 0 ? null : authority.slice(0, closingBracket + 1)
  }
  return authority.split(':', 1)[0]
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((part) => !/^(?:0|[1-9]\d{0,2})$/.test(part))) return null
  const octets = parts.map(Number)
  if (octets.some((octet) => octet > 255)) return null
  return octets as [number, number, number, number]
}

function isLocalIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  )
}

function parseIpv6(host: string): number[] | null {
  if (!host.includes(':') || host.includes('%')) return null
  let address = host
  if (address.includes('.')) {
    const lastColon = address.lastIndexOf(':')
    if (lastColon < 0) return null
    const ipv4 = parseIpv4(address.slice(lastColon + 1))
    if (!ipv4) return null
    const high = ((ipv4[0] << 8) | ipv4[1]).toString(16)
    const low = ((ipv4[2] << 8) | ipv4[3]).toString(16)
    address = `${address.slice(0, lastColon + 1)}${high}:${low}`
  }
  const compressed = address.includes('::')
  if (compressed && address.indexOf('::') !== address.lastIndexOf('::')) return null
  const [leftText, rightText = ''] = compressed ? address.split('::') : [address, '']
  const left = leftText ? leftText.split(':') : []
  const right = rightText ? rightText.split(':') : []
  const segments = [...left, ...right]
  if (segments.some((part) => !/^[0-9a-f]{1,4}$/i.test(part))) return null
  if (compressed ? segments.length >= 8 : segments.length !== 8) return null
  const words = segments.map((part) => Number.parseInt(part, 16))
  if (compressed) words.splice(left.length, 0, ...new Array(8 - words.length).fill(0))
  return words.length === 8 ? words : null
}

function isLocalHost(host: string): boolean {
  const h = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (h === 'localhost') return true
  const ipv4 = parseIpv4(h)
  if (ipv4) return isLocalIpv4(ipv4)

  const ipv6 = parseIpv6(h)
  if (!ipv6) return false
  if (ipv6.slice(0, 7).every((word) => word === 0) && (ipv6[7] === 0 || ipv6[7] === 1)) return true
  if ((ipv6[0] & 0xfe00) === 0xfc00) return true // IPv6 unique-local
  if ((ipv6[0] & 0xffc0) === 0xfe80) return true // IPv6 link-local
  const ipv4Mapped = ipv6.slice(0, 5).every((word) => word === 0) && ipv6[5] === 0xffff
  if (ipv4Mapped) {
    return isLocalIpv4([ipv6[6] >>> 8, ipv6[6] & 0xff, ipv6[7] >>> 8, ipv6[7] & 0xff])
  }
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
  return [
    ...new Set(
      readHosts().flatMap((saved) => {
        try {
          return [normalizeHost(saved)]
        } catch {
          return []
        }
      }),
    ),
  ]
}

export function isHostAllowed(host: string): boolean {
  try {
    return loadAllowedHosts().includes(normalizeHost(host))
  } catch {
    return false
  }
}

/** Accept a hostname only; URLs, credentials, paths, and ports are not host entries. */
export function normalizeHost(input: string): string {
  const value = input.trim()
  if (!value || /[\s/@?#]/.test(value) || value.includes('://')) {
    throw new Error('Enter a hostname only, without a scheme, port, path, or credentials.')
  }
  let parsed: URL
  try {
    parsed = new URL(`http://${value}`)
  } catch {
    throw new Error('Enter a valid hostname.')
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('Enter a hostname only, without a scheme, port, path, or credentials.')
  }
  return parsed.hostname.toLowerCase().replace(/\.$/, '')
}

/** Records an explicit approval for one host; it survives reloads. */
export function allowHost(host: string): void {
  const normalized = normalizeHost(host)
  const hosts = readHosts()
    .map((saved) => {
      try {
        return normalizeHost(saved)
      } catch {
        return ''
      }
    })
    .filter(Boolean)
  if (!hosts.includes(normalized)) {
    localStorage.setItem(ALLOWED_HOSTS_KEY, JSON.stringify([...hosts, normalized]))
  }
}

/** Removes an explicit host approval immediately. */
export function revokeHost(host: string): void {
  const normalized = normalizeHost(host)
  const hosts = readHosts().filter((saved) => {
    try {
      return normalizeHost(saved) !== normalized
    } catch {
      return false
    }
  })
  localStorage.setItem(ALLOWED_HOSTS_KEY, JSON.stringify(hosts))
}

/** Read-only type descriptions shown before an external request is sent. */
export function taskDataCategories(kind: string): string[] {
  if (kind === 'diagnose' || kind === 'diagnose-follow-up') {
    return [
      'target_window',
      'diagnostic_evidence',
      ...(kind === 'diagnose-follow-up' ? ['diagnosis', 'question'] : []),
    ]
  }
  if (kind === 'config-proposal')
    return ['target', 'instruction', 'redacted_config_projection', 'impact_context']
  if (kind === 'rule-cases') return ['target', 'rule_expression']
  if (kind === 'briefing')
    return [
      'target_window',
      'alerts',
      'write_history',
      'dead_letters_engine',
      'dead_letters_ingress',
      'config_audit',
      'coverage',
    ]
  return ['conversation', 'tool_schemas']
}

const SECRET_FIELD =
  /(?:^|[_-])(?:api[_-]?key|password|passwd|secret|token|access[_-]?token|auth(?:orization)?|private[_-]?key|headers?)(?:$|[_-])/i
const SAFE_SECRET_PLACEHOLDER = /^<secret:(?:set|unset)>$/i
const SENSITIVE_ASSIGNMENT =
  /(?:^|[^A-Za-z0-9_<])["']?(?:api[_-]?key|password|passwd|secret|token|access[_-]?token|authorization|auth[_-]?header|private[_-]?key)["']?\s*[:=]\s*["']?(?!<secret:(?:set|unset)>)[^\s,;"'}]+/i
const URL_CREDENTIALS = /\b[a-z][a-z\d+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i
const BEARER_CREDENTIAL = /\b(?:Bearer\s+[A-Za-z0-9._~+/-]+=*|Basic\s+[A-Za-z0-9+/]{8,}={0,2})/i

/** Fail closed before serialization reaches fetch if the model payload contains credentials. */
export function assertNoSecrets(payload: unknown, knownSecrets: string[] = []): void {
  const seen = new Set<object>()
  const fragments: string[] = []
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      fragments.push(value)
      const trimmed = value.trim()
      if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length <= 2_000_000) {
        let parsed: unknown
        let isJson = false
        try {
          parsed = JSON.parse(trimmed) as unknown
          isJson = true
        } catch {
          // Non-JSON strings are still checked as text below.
        }
        if (isJson) visit(parsed)
      }
      return
    }
    if (typeof value !== 'object' || value === null || seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      value.forEach(visit)
      return
    }
    for (const [key, nested] of Object.entries(value)) {
      const safeStatusMarker =
        /^(?:secret|password|token|api[_-]?key)_set$/i.test(key) && typeof nested === 'boolean'
      if (
        SECRET_FIELD.test(key) &&
        !safeStatusMarker &&
        !(typeof nested === 'string' && SAFE_SECRET_PLACEHOLDER.test(nested))
      ) {
        throw new Error('AI request blocked because a credential-like field was present.')
      }
      visit(nested)
    }
  }
  visit(payload)
  const text = fragments.join('\n')
  if (
    URL_CREDENTIALS.test(text) ||
    BEARER_CREDENTIAL.test(text) ||
    SENSITIVE_ASSIGNMENT.test(text) ||
    knownSecrets.some((secret) => secret.length > 0 && text.includes(secret))
  ) {
    throw new Error('AI request blocked because credential-like data was present.')
  }
}

export interface EgressEntry {
  taskId?: string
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
