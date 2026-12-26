// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { assertNoSecrets, classifyEndpoint, taskDataCategories } from '@/lib/aiEgress'

it('describes all recap sources, including both queues and config audits, without claiming unrelated task data', () => {
  expect(taskDataCategories('briefing')).toEqual([
    'target_window',
    'alerts',
    'write_history',
    'dead_letters_engine',
    'dead_letters_ingress',
    'config_audit',
    'coverage',
  ])
  expect(taskDataCategories('rule-cases')).toEqual(['target', 'rule_expression'])
  expect(taskDataCategories('config-proposal')).toEqual([
    'target',
    'instruction',
    'redacted_config_projection',
    'impact_context',
  ])
  expect(taskDataCategories('diagnose-follow-up')).toContain('question')
})

describe('classifyEndpoint', () => {
  it('does not mistake IP-looking domain prefixes for local addresses', () => {
    for (const host of [
      '10.attacker.example',
      '127.attacker.example',
      '192.168.attacker.example',
      '172.16.attacker.example',
      '169.254.attacker.example',
      '10.0.0.1.attacker.example',
    ]) {
      expect(classifyEndpoint(`https://${host}/v1`).external, host).toBe(true)
    }
  })

  it('marks only complete private IPv4 literals, localhost and local IPv6 literals as local', () => {
    for (const host of [
      '10.0.0.1',
      '127.0.0.1',
      '192.168.1.1',
      '172.16.0.1',
      '172.31.255.255',
      '169.254.1.1',
      'localhost',
      '[::1]',
      '[::]',
      '[fc00::1]',
      '[fdff:ffff::1]',
      '[fe80::1]',
      '[fe90::1]',
      '[::ffff:10.1.2.3]',
    ]) {
      expect(classifyEndpoint(`http://${host}`).external, host).toBe(false)
    }
    for (const host of ['172.15.0.1', '172.32.0.1', '8.8.8.8', '[2001:db8::1]']) {
      expect(classifyEndpoint(`http://${host}`).external, host).toBe(true)
    }
  })

  it('does not treat URL parser shorthand or malformed URL text as an approved local IP', () => {
    expect(classifyEndpoint('http://127.1').external).toBe(true)
    expect(classifyEndpoint('127.0.0.1').external).toBe(true)
    expect(classifyEndpoint('http://10.999.0.1').external).toBe(true)
  })
})

describe('assertNoSecrets', () => {
  it('rejects sensitive fields recursively inside JSON-encoded message strings', () => {
    for (const key of ['password', 'token', 'apiKey', 'authorization']) {
      const message = JSON.stringify({ nested: { [key]: 'synthetic-hidden-credential' } })
      expect(() => assertNoSecrets({ content: message }), key).toThrow(/credential/i)
    }
  })

  it('does not swallow a recursive secret rejection while parsing nested JSON strings', () => {
    const payload = {
      content: JSON.stringify({ inner: JSON.stringify({ token: 'planted-fixture' }) }),
    }
    expect(() => assertNoSecrets(payload)).toThrow(/credential/i)
  })

  it('rejects credential assignments and embedded credentials from non-HTTP URL schemes', () => {
    for (const value of [
      '"password":"synthetic-hidden-credential"',
      'token=synthetic-hidden-credential',
      'mqtt://operator:synthetic-hidden-credential@broker.example/topic',
      'Bearer synthetic-hidden-credential',
      'Basic c3ludGhldGljLXNlY3JldA==',
    ]) {
      expect(() => assertNoSecrets({ content: value })).toThrow(/credential/i)
    }
  })

  it('allows explicit secret-presence markers and serialized redacted placeholders', () => {
    const redacted = {
      global: { api: { secret_set: true, tls_enabled: false } },
      redacted: ['global.api.secret'],
      password: '<secret:set>',
    }
    expect(() => assertNoSecrets({ content: JSON.stringify(redacted) })).not.toThrow()
    expect(() =>
      assertNoSecrets({ content: JSON.stringify({ content: JSON.stringify(redacted) }) }),
    ).not.toThrow()
    expect(() => assertNoSecrets({ api_key_set: true, password: '<secret:unset>' })).not.toThrow()
    expect(() => assertNoSecrets({ token_set: false })).not.toThrow()
  })
})
