import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import { readRuntimeConfig } from '../../src/infrastructure/config'

describe('ssh-mcp runtime config', () => {
  it('starts with an empty host allowlist when no host config is provided', () => {
    const config = readRuntimeConfig({})
    expect(config.hosts).toEqual([])
  })

  it('loads both Windows and Linux hosts from SSH_HOSTS_JSON without storing secrets', () => {
    const config = readRuntimeConfig({
      SSH_KEYCHAIN_SERVICE: 'custom-ssh',
      SSH_HOSTS_JSON: JSON.stringify([
        { alias: 'WIN-01', host: '192.0.2.10', username: 'ops', os: 'windows' },
        { alias: 'LINUX-01', host: '192.0.2.20', username: 'deploy', os: 'linux' }
      ])
    })
    expect(config.hosts.map((h) => `${h.alias}:${h.os}`)).toEqual([
      'win-01:windows',
      'linux-01:linux'
    ])
    expect(config.hosts[0]?.keychainService).toBe('custom-ssh')
  })

  it('rejects malformed SSH_HOSTS_JSON or entries missing os', () => {
    expect(() => readRuntimeConfig({ SSH_HOSTS_JSON: 'not-json' })).toThrow(McpDomainError)
    expect(() =>
      readRuntimeConfig({
        SSH_HOSTS_JSON: JSON.stringify([{ alias: 'app-01', host: '192.0.2.10', username: 'ops' }])
      })
    ).toThrow(McpDomainError)
  })
})
