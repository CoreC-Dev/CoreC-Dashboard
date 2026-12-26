// @vitest-environment jsdom
// Theme bootstrap: index.html carries an inline, synchronous
// script that applies the saved theme before the first paint so dark users
// never flash a light frame. Two things must hold:
//  1. Behavior — the script resolves localStorage.corec_theme exactly like
//     themeStore.applyThemeToDOM does (explicit variants keep their own
//     data-theme name; system/invalid values resolve via prefers-color-scheme).
//  2. CSP — script-src pins the script's sha256 hash; editing the script
//     without re-pinning gets it BLOCKED by the CSP, so the test recomputes
//     the hash and compares.
//
// Node builtins are not typeable here: the web tsconfig has
// "types": ["vite/client"], so `node:fs` imports fail tsc, while a plain
// relative import ('../index.html?raw') trips the custom-lint
// no-relative-imports rule. import.meta.glob threads the needle: the glob
// path is a string argument (not an import statement) and vite/client types
// the call itself. The sha256 uses node:crypto (jsdom's crypto lacks SubtleCrypto).
// @ts-expect-error — node builtin; the app tsconfig intentionally omits node types.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'

const htmlModules = import.meta.glob('../index.html', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>
// Normalize CRLF: the pinned hash is computed over the committed (LF) bytes;
// a Windows checkout must not change what the CSP is compared against.
const html = (Object.values(htmlModules)[0] ?? '').replace(/\r\n/g, '\n')

function extractInlineScript(source: string): string {
  const match = source.match(/<script>([\s\S]*?)<\/script>/)
  expect(match, 'index.html must contain a plain inline <script> (theme bootstrap)').toBeTruthy()
  return match![1]
}

function cspScriptSrc(source: string): string {
  const match = source.match(/content="[^"]*script-src ([^;]*);/)
  expect(match, 'index.html must carry a CSP meta with a script-src directive').toBeTruthy()
  return match![1]
}

const script = extractInlineScript(html)

it('allows local Monaco workers without allowing blob scripts on the page', () => {
  expect(html).toContain("worker-src 'self' blob:;")
  expect(cspScriptSrc(html)).not.toMatch(/blob:|unsafe-inline|unsafe-eval/)
})

// jsdom has no matchMedia; the bootstrap reads prefers-color-scheme when the
// saved theme is system/invalid.
function stubPrefersDark(dark: boolean) {
  const stub = (query: string) => ({
    matches: dark && query.includes('dark'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })
  Object.defineProperty(window, 'matchMedia', { value: stub, configurable: true })
}

/** Run the real bootstrap against a saved theme and return the DOM result. */
function bootWith(savedTheme: string | null, prefersDark = false) {
  localStorage.clear()
  if (savedTheme !== null) localStorage.setItem('corec_theme', savedTheme)
  stubPrefersDark(prefersDark)
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.classList.remove('dark')

  // The script is an IIFE designed for a <script> tag — run it verbatim.
  const run = new Function(script)
  run()

  return {
    dataTheme: document.documentElement.getAttribute('data-theme'),
    hasDarkClass: document.documentElement.classList.contains('dark'),
  }
}

function sha256Base64(text: string): string {
  // Node's crypto is available to the test runner; jsdom's `crypto` does not
  // expose SubtleCrypto.
  return createHash('sha256').update(text).digest('base64')
}

describe('theme bootstrap', () => {
  it('index.html has the bootstrap before the app module script', () => {
    const bootPos = html.indexOf('<script>')
    const modulePos = html.indexOf('<script type="module"')
    expect(bootPos).toBeGreaterThan(-1)
    expect(modulePos).toBeGreaterThan(bootPos)
  })

  it('CSP pins the exact sha256 hash of the inline script', () => {
    const digest = sha256Base64(script)
    expect(cspScriptSrc(html)).toContain(`'sha256-${digest}'`)
  })

  it('keeps the explicit dark variant names (themeStore parity)', () => {
    expect(bootWith('dark')).toEqual({ dataTheme: 'dark', hasDarkClass: true })
    expect(bootWith('dark-midnight')).toEqual({ dataTheme: 'dark-midnight', hasDarkClass: true })
    expect(bootWith('dark-forest')).toEqual({ dataTheme: 'dark-forest', hasDarkClass: true })
  })

  it('light variants get no .dark class', () => {
    expect(bootWith('light')).toEqual({ dataTheme: 'light', hasDarkClass: false })
    expect(bootWith('light-sepia')).toEqual({ dataTheme: 'light-sepia', hasDarkClass: false })
    expect(bootWith('light-nord')).toEqual({ dataTheme: 'light-nord', hasDarkClass: false })
  })

  it('system/unknown/missing values resolve via prefers-color-scheme', () => {
    expect(bootWith('system', true)).toEqual({ dataTheme: 'dark', hasDarkClass: true })
    expect(bootWith('system', false)).toEqual({ dataTheme: 'light', hasDarkClass: false })
    expect(bootWith('garbage-value', true)).toEqual({ dataTheme: 'dark', hasDarkClass: true })
    expect(bootWith(null, false)).toEqual({ dataTheme: 'light', hasDarkClass: false })
  })
})
