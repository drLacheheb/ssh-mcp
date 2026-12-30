import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import {
  buildSecretLookup,
  buildStorePasswordHint,
  DEFAULT_KEYCHAIN_SERVICE,
  filterHostsByOs,
  resolveAllowedHost,
  type SshHostProfile
} from '../../src'

const SAMPLE_HOSTS: readonly SshHostProfile[] = [
  {
    alias: 'win-01',
    host: '192.0.2.10',
    port: 22,
    username: 'ops',
    os: 'windows',
    keychainService: DEFAULT_KEYCHAIN_SERVICE
  },
  {
    alias: 'linux-01',
    host: '192.0.2.20',
    port: 22,
    username: 'ops',
    os: 'linux',
    keychainService: DEFAULT_KEYCHAIN_SERVICE
  }
]

describe('host-registry', () => {
  it('resolves allowlisted host aliases case-insensitively', () => {
    const resolved = resolveAllowedHost(SAMPLE_HOSTS, '  WIN-01 ')
    expect(resolved.host).toBe('192.0.2.10')
    expect(buildSecretLookup(resolved)).toEqual({
      service: 'ssh-mcp',
      account: 'ops@win-01'
    })
  })

  it('rejects hosts outside the explicit allowlist', () => {
    expect(() => resolveAllowedHost(SAMPLE_HOSTS, 'unknown-host')).toThrow(McpDomainError)
  })

  it('filters hosts by target OS and formats cross-platform keychain hint', () => {
    const windowsOnly = filterHostsByOs(SAMPLE_HOSTS, 'windows')
    expect(windowsOnly.map((h) => h.alias)).toEqual(['win-01'])
    const firstHost = SAMPLE_HOSTS[0]
    expect(firstHost).toBeDefined()
    const hint = firstHost ? buildStorePasswordHint(firstHost, 'ssh-mcp') : ''
    expect(hint).toContain('service "ssh-mcp"')
    expect(hint).toContain('account "ops@win-01"')
    expect(hint).toContain('ssh-mcp --set-password win-01')
  })
})
