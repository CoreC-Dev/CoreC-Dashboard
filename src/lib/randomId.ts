let fallbackSequence = 0

/** Create a non-secret request ID across secure and plain-HTTP browser contexts. */
export function createRequestId(): string {
  const webCrypto = globalThis.crypto
  if (typeof webCrypto?.randomUUID === 'function') {
    try {
      return webCrypto.randomUUID()
    } catch {
      // Fall back for implementations that expose but cannot use randomUUID.
    }
  }
  if (typeof webCrypto?.getRandomValues === 'function') {
    try {
      const bytes = webCrypto.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    } catch {
      // Request IDs are not secrets; use a local uniqueness fallback below.
    }
  }

  fallbackSequence += 1
  return `local-${Date.now().toString(36)}-${fallbackSequence.toString(36)}-${Math.random().toString(36).slice(2)}`
}
