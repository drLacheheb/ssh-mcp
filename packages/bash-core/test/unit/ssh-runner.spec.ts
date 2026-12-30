import type { ISecretStore } from '@ssh-mcp/keychain'
import {
  DEFAULT_KEYCHAIN_SERVICE,
  type ISshTransport,
  type SshExecOptions,
  type SshHostProfile
} from '@ssh-mcp/ssh-core'
import { describe, expect, it } from 'vitest'

import { SshBashRunner } from '../../src/ssh-runner'

const PROFILE: SshHostProfile = {
  alias: 'linux-01',
  host: '192.0.2.20',
  port: 22,
  username: 'ops',
  os: 'linux',
  keychainService: DEFAULT_KEYCHAIN_SERVICE
}

describe('SshBashRunner', () => {
  it('runs non-sudo scripts via bash -s and sudo scripts via stdin-fed sudo -S', async () => {
    const calls: SshExecOptions[] = []
    const transport: ISshTransport = {
      exec: (_profile, options) => {
        calls.push(options)
        return Promise.resolve({
          hostAlias: 'linux-01',
          exitCode: 0,
          stdout: 'ok\n',
          stderr: '',
          durationMs: 5,
          truncated: false
        })
      }
    }
    const secrets: ISecretStore = {
      getSecret: () => Promise.resolve('top-secret-pass'),
      hasSecret: () => Promise.resolve(true),
      setSecret: () => Promise.resolve(),
      deleteSecret: () => Promise.resolve(true)
    }

    const runner = new SshBashRunner({
      transport,
      secrets,
      maxOutputBytes: 64 * 1024,
      cliName: 'ssh-mcp'
    })

    await runner.executeScript(PROFILE, 'uptime', { timeoutMs: 10_000 })
    expect(calls[0]?.command).toBe('bash --noprofile --norc -s')
    expect(calls[0]?.stdin).toBe('uptime\n')

    await runner.executeScript(PROFILE, 'systemctl restart nginx', {
      timeoutMs: 10_000,
      strict: true
    })
    expect(calls[1]?.stdin).toBe('set -eo pipefail\nsystemctl restart nginx\n')

    await runner.executeScript(PROFILE, 'docker ps', { timeoutMs: 10_000, sudo: true })
    expect(calls[2]?.command).toContain("sudo -S -p ''")
    expect(calls[2]?.command).not.toContain('top-secret-pass')
    expect(calls[2]?.stdin).toBe('top-secret-pass\n')
  })
})
