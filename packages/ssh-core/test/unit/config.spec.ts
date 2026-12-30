import { writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { ISecretStore, SecretLookup } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import { checkHostsKeychainStatus, DEFAULT_KEYCHAIN_SERVICE, type SshHostProfile } from '../../src'
import {
  loadAllKeychainHosts,
  readSshRuntimeConfig,
  resolveRuntimeHosts,
  saveKeychainHosts
} from '../../src/config'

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

function createFakeStore(): ISecretStore {
  const map = new Map<string, string>()
  const key = (lookup: SecretLookup) => `${lookup.service}:${lookup.account}`
  return {
    getSecret: (lookup) => Promise.resolve(map.get(key(lookup))),
    hasSecret: (lookup) => Promise.resolve(map.has(key(lookup))),
    setSecret: (lookup, secret) => {
      map.set(key(lookup), secret)
      return Promise.resolve()
    },
    deleteSecret: (lookup) => Promise.resolve(map.delete(key(lookup)))
  }
}

describe('ssh-core config and host status', () => {
  it('returns an empty allowlist and default transfer limit when env vars are unset', () => {
    const config = readSshRuntimeConfig({}, { os: 'windows' })
    expect(config.hosts).toEqual([])
    expect(config.keychainService).toBe(DEFAULT_KEYCHAIN_SERVICE)
    expect(config.maxTransferBytes).toBe(50 * 1024 * 1024)

    const custom = readSshRuntimeConfig({ SSH_MAX_TRANSFER_BYTES: '1048576' })
    expect(custom.maxTransferBytes).toBe(1_048_576)
  })

  it('parses SSH_HOSTS_JSON filtered by target OS and rejects invalid JSON', () => {
    const config = readSshRuntimeConfig(
      {
        SSH_KEYCHAIN_SERVICE: 'custom-ssh',
        SSH_HOSTS_JSON: JSON.stringify([
          { alias: 'WIN-01', host: '192.0.2.10', username: 'ops', os: 'windows' },
          { alias: 'linux-01', host: '192.0.2.20', username: 'ops', os: 'linux' }
        ])
      },
      { os: 'windows' }
    )
    expect(config.hosts.map((h) => h.alias)).toEqual(['win-01'])
    expect(config.hosts[0]?.keychainService).toBe('custom-ssh')

    expect(() => readSshRuntimeConfig({ SSH_HOSTS_JSON: 'not-json' }, { os: 'windows' })).toThrow(
      McpDomainError
    )
  })

  it('loads hosts from SSH_HOSTS_FILE and checks keychain readiness', async () => {
    const file = path.join(os.tmpdir(), `ssh-hosts-${String(Date.now())}.json`)
    writeFileSync(
      file,
      JSON.stringify([{ alias: 'app-01', host: '192.0.2.15', username: 'ops' }]),
      'utf8'
    )
    const config = readSshRuntimeConfig({ SSH_HOSTS_FILE: file }, { os: 'windows' })
    expect(config.hosts.map((h) => h.alias)).toEqual(['app-01'])

    const statuses = await checkHostsKeychainStatus(
      SAMPLE_HOSTS.slice(0, 1),
      () => Promise.resolve(false),
      'ssh-mcp'
    )
    expect(statuses[0]?.keychainReady).toBe(false)
    expect(statuses[0]?.storeHint).toContain('ssh-mcp --set-password win-01')
  })

  it('stores and resolves OS-filtered hosts from the OS keychain without overwriting other OS hosts', async () => {
    const store = createFakeStore()
    await saveKeychainHosts(store, SAMPLE_HOSTS)

    const all = await loadAllKeychainHosts(store, 'windows')
    expect(all.map((h) => h.alias)).toEqual(['win-01', 'linux-01'])

    const config = readSshRuntimeConfig({}, { os: 'windows' })
    const windowsOnly = await resolveRuntimeHosts(config, store, 'windows')
    expect(windowsOnly.map((h) => h.alias)).toEqual(['win-01'])

    await saveKeychainHosts(store, [])
    await expect(loadAllKeychainHosts(store, 'windows')).resolves.toEqual([])
  })
})
