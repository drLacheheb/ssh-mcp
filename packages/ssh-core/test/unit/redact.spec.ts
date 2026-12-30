import { describe, expect, it } from 'vitest'

import { redactSecrets, truncateOutput } from '../../src'

describe('redact and truncate', () => {
  it('redacts literal secrets, connection passwords, bearer tokens, and private keys', () => {
    const sample = [
      'Login ok with SuperSecret99',
      'Server=192.0.2.10;User Id=svc;Password=MyDbPass!;',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.xyz',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----'
    ].join('\n')

    const redacted = redactSecrets(sample, ['SuperSecret99'])
    expect(redacted).not.toContain('SuperSecret99')
    expect(redacted).not.toContain('MyDbPass!')
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(redacted).not.toContain('abc123')
    expect(redacted).toContain('Password=[REDACTED]')
    expect(redacted).toContain('Authorization: Bearer [REDACTED]')
  })

  it('truncates oversized output cleanly without splitting multi-byte UTF-8 characters', () => {
    expect(truncateOutput('hello', 100)).toEqual({ text: 'hello', truncated: false })
    const result = truncateOutput('abcdefghij', 4)
    expect(result.truncated).toBe(true)
    expect(result.text).toContain('abcd')
    expect(result.text).toContain('[truncated: 10 bytes total, limit 4')

    const utf8 = truncateOutput('café', 4)
    expect(utf8.truncated).toBe(true)
    expect(utf8.text).not.toContain('\uFFFD')
    expect(utf8.text.startsWith('caf\n')).toBe(true)
  })
})
