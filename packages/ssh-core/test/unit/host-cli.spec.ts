import type { ISecretStore, SecretLookup } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it, vi } from 'vitest'

import { DEFAULT_KEYCHAIN_SERVICE } from '../../src'
import { readSshRuntimeConfig, resolveRuntimeHosts } from '../../src/config'
import { handleSshHostCli } from '../../src/host-cli'

function createFakeStore(): { readonly store: ISecretStore; readonly map: Map<string, string> } {
  const map = new Map<string, string>()
  const key = (lookup: SecretLookup) => `${lookup.service}:${lookup.account}`
  return {
    map,
    store: {
      getSecret: (lookup) => Promise.resolve(map.get(key(lookup))),
      hasSecret: (lookup) => Promise.resolve(map.has(key(lookup))),
      setSecret: (lookup, secret) => {
        map.set(key(lookup), secret)
        return Promise.resolve()
      },
      deleteSecret: (lookup) => Promise.resolve(map.delete(key(lookup)))
    }
  }
}

describe('handleSshHostCli', () => {
  it('returns false when no host CLI flag is provided', async () => {
    const { store } = createFakeStore()
    const config = readSshRuntimeConfig({}, { os: 'windows' })
    await expect(
      handleSshHostCli([], { config, os: 'windows', cliName: 'ssh-mcp' }, { store })
    ).resolves.toBe(false)
  })

  it('adds, lists, updates password, and removes hosts isolated by target OS', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const { store, map } = createFakeStore()
    const winCfg = readSshRuntimeConfig({}, { os: 'windows' })
    const linuxCfg = readSshRuntimeConfig({}, { os: 'linux' })
    const winCtx = { config: winCfg, os: 'windows' as const, cliName: 'ssh-mcp' }
    const linuxCtx = { config: linuxCfg, os: 'linux' as const, cliName: 'ssh-mcp' }
    try {
      const winAnswers = ['WIN-01', '192.0.2.10', '', 'ops', 'Primary app host']
      await handleSshHostCli(['--add-host'], winCtx, {
        store,
        readLine: () => Promise.resolve(winAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('win-pass')
      })

      const linuxAnswers = ['LINUX-01', '192.0.2.20', '2222', 'deploy', 'App node']
      await handleSshHostCli(['--add-host'], linuxCtx, {
        store,
        readLine: () => Promise.resolve(linuxAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('linux-pass')
      })

      expect((await resolveRuntimeHosts(winCfg, store, 'windows')).map((h) => h.alias)).toEqual([
        'win-01'
      ])
      expect((await resolveRuntimeHosts(linuxCfg, store, 'linux')).map((h) => h.alias)).toEqual([
        'linux-01'
      ])

      await expect(handleSshHostCli(['--list-hosts'], linuxCtx, { store })).resolves.toBe(true)
      await expect(
        handleSshHostCli(['--set-password', 'LINUX-01'], linuxCtx, {
          store,
          readSecret: () => Promise.resolve('rotated-linux')
        })
      ).resolves.toBe(true)
      expect(map.get('ssh-mcp:deploy@linux-01')).toBe('rotated-linux')

      await expect(
        handleSshHostCli(['--remove-host', 'linux-01'], linuxCtx, { store })
      ).resolves.toBe(true)
      expect((await resolveRuntimeHosts(winCfg, store, 'windows')).map((h) => h.alias)).toEqual([
        'win-01'
      ])
      expect(map.get('ssh-mcp:ops@win-01')).toBe('win-pass')
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('edits host IP without re-entering password and migrates password if username changes', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const { store, map } = createFakeStore()
    const config = readSshRuntimeConfig({}, { os: 'linux' })
    const ctx = { config, os: 'linux' as const, cliName: 'ssh-mcp' }
    try {
      const addAnswers = ['node-01', '192.0.2.10', '', 'ops', 'App server']
      await handleSshHostCli(['--add-host'], ctx, {
        store,
        readLine: () => Promise.resolve(addAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('keep-me')
      })

      const editIpAnswers = ['192.0.2.99', '', '', '']
      await handleSshHostCli(['--edit-host', 'node-01'], ctx, {
        store,
        readLine: () => Promise.resolve(editIpAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('')
      })
      expect((await resolveRuntimeHosts(config, store, 'linux'))[0]?.host).toBe('192.0.2.99')
      expect(map.get('ssh-mcp:ops@node-01')).toBe('keep-me')

      const editUserAnswers = ['', '2222', 'admin', '-']
      await handleSshHostCli(['--edit-host', 'node-01'], ctx, {
        store,
        readLine: () => Promise.resolve(editUserAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('')
      })

      const afterEdit = await resolveRuntimeHosts(config, store, 'linux')
      expect(afterEdit[0]).toEqual({
        alias: 'node-01',
        host: '192.0.2.99',
        port: 2222,
        username: 'admin',
        os: 'linux',
        keychainService: DEFAULT_KEYCHAIN_SERVICE
      })
      expect(map.has('ssh-mcp:ops@node-01')).toBe(false)
      expect(map.get('ssh-mcp:admin@node-01')).toBe('keep-me')
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('deletes only password via --delete-password and rejects missing or unknown alias', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const { store, map } = createFakeStore()
    const config = readSshRuntimeConfig(
      {
        SSH_HOSTS_JSON: JSON.stringify([{ alias: 'win-01', host: '192.0.2.10', username: 'ops' }])
      },
      { os: 'windows' }
    )
    const ctx = { config, os: 'windows' as const, cliName: 'ssh-mcp' }
    map.set('ssh-mcp:ops@win-01', 'demo-pass')
    try {
      await expect(handleSshHostCli(['--delete-password', 'win-01'], ctx, { store })).resolves.toBe(
        true
      )
      expect(map.has('ssh-mcp:ops@win-01')).toBe(false)
      await expect(handleSshHostCli(['--set-password'], ctx, { store })).rejects.toThrow(
        McpDomainError
      )
      await expect(handleSshHostCli(['--remove-host', 'unknown'], ctx, { store })).rejects.toThrow(
        McpDomainError
      )
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('prints --help and --version and keeps same-alias hosts isolated across OSes', async () => {
    const logged: string[] = []
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((msg: unknown) => {
      logged.push(String(msg))
    })
    const { store, map } = createFakeStore()
    const winCfg = readSshRuntimeConfig({}, { os: 'windows' })
    const linuxCfg = readSshRuntimeConfig({}, { os: 'linux' })
    const winCtx = {
      config: winCfg,
      os: 'windows' as const,
      cliName: 'ssh-mcp',
      version: '0.1.4'
    }
    const linuxCtx = {
      config: linuxCfg,
      os: 'linux' as const,
      cliName: 'ssh-mcp',
      version: '0.1.1'
    }
    try {
      await expect(handleSshHostCli(['--help'], winCtx, { store })).resolves.toBe(true)
      await expect(handleSshHostCli(['-v'], linuxCtx, { store })).resolves.toBe(true)
      expect(logged[0]).toContain('--edit-host')
      expect(logged[1]).toBe('ssh-mcp 0.1.1')

      const winAnswers = ['app-01', '192.0.2.10', '', 'winops', '']
      await handleSshHostCli(['--add-host'], winCtx, {
        store,
        readLine: () => Promise.resolve(winAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('win-secret')
      })

      const linuxAnswers = ['app-01', '192.0.2.20', '', 'linops', '']
      await handleSshHostCli(['--add-host'], linuxCtx, {
        store,
        readLine: () => Promise.resolve(linuxAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('linux-secret')
      })

      await handleSshHostCli(['--remove-host', 'app-01'], linuxCtx, { store })
      expect((await resolveRuntimeHosts(linuxCfg, store, 'linux')).length).toBe(0)
      expect((await resolveRuntimeHosts(winCfg, store, 'windows'))[0]?.host).toBe('192.0.2.10')
      expect(map.get('ssh-mcp:winops@app-01')).toBe('win-secret')
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('supports unified multi-OS ssh-mcp mode by prompting for target OS on add and edit', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const { store } = createFakeStore()
    const config = readSshRuntimeConfig({})
    const ctx = { config, cliName: 'ssh-mcp', version: '0.1.0' }
    try {
      const addWin = ['win-01', 'windows', '192.0.2.10', '', 'ops', 'Web host']
      await handleSshHostCli(['--add-host'], ctx, {
        store,
        readLine: () => Promise.resolve(addWin.shift() ?? ''),
        readSecret: () => Promise.resolve('win-pass')
      })

      const addLinux = ['linux-01', 'linux', '192.0.2.20', '', 'deploy', 'App node']
      await handleSshHostCli(['--add-host'], ctx, {
        store,
        readLine: () => Promise.resolve(addLinux.shift() ?? ''),
        readSecret: () => Promise.resolve('linux-pass')
      })

      const all = await resolveRuntimeHosts(config, store)
      expect(all.map((h) => `${h.alias}:${h.os}`)).toEqual(['win-01:windows', 'linux-01:linux'])

      const editAnswers = ['', '192.0.2.25', '', '', '']
      await handleSshHostCli(['--edit-host', 'linux-01'], ctx, {
        store,
        readLine: () => Promise.resolve(editAnswers.shift() ?? ''),
        readSecret: () => Promise.resolve('')
      })
      const updated = await resolveRuntimeHosts(config, store)
      expect(updated.find((h) => h.alias === 'linux-01')?.host).toBe('192.0.2.25')

      await expect(
        handleSshHostCli(['--test-host', 'linux-01'], ctx, {
          store,
          testConnection: () => Promise.resolve({ durationMs: 42 })
        })
      ).resolves.toBe(true)
      await expect(handleSshHostCli(['--unknown-flag'], ctx, { store })).rejects.toThrow(
        McpDomainError
      )
      const badAlias = ['bad alias/name', 'linux', '192.0.2.30', '', 'ops', '']
      await expect(
        handleSshHostCli(['--add-host'], ctx, {
          store,
          readLine: () => Promise.resolve(badAlias.shift() ?? ''),
          readSecret: () => Promise.resolve('pass')
        })
      ).rejects.toThrow(McpDomainError)
    } finally {
      infoSpy.mockRestore()
    }
  })
})
