import type { ISecretStore } from '@ssh-mcp/keychain'
import {
  DEFAULT_KEYCHAIN_SERVICE,
  type ISshTransport,
  type SshExecOptions,
  type SshHostProfile
} from '@ssh-mcp/ssh-core'
import { describe, expect, it } from 'vitest'

import { SshPowerShellRunner } from '../../src/ssh-runner'

const PROFILE: SshHostProfile = {
  alias: 'win-01',
  host: '192.0.2.10',
  port: 22,
  username: 'ops',
  os: 'windows',
  keychainService: DEFAULT_KEYCHAIN_SERVICE
}

describe('SshPowerShellRunner', () => {
  it('configures code page 65001 and BOM-less UTF-8 console/pipeline encoding before script', async () => {
    const calls: SshExecOptions[] = []
    const transport: ISshTransport = {
      exec: (_profile, options) => {
        calls.push(options)
        return Promise.resolve({
          hostAlias: 'win-01',
          exitCode: 0,
          stdout: 'mardi 29 décembre 2026\n',
          stderr: '',
          durationMs: 10,
          truncated: false
        })
      }
    }
    const secrets: ISecretStore = {
      getSecret: () => Promise.resolve('demo-pass'),
      hasSecret: () => Promise.resolve(true),
      setSecret: () => Promise.resolve(),
      deleteSecret: () => Promise.resolve(true)
    }

    const runner = new SshPowerShellRunner({
      transport,
      secrets,
      maxOutputBytes: 64 * 1024
    })

    await runner.executeScript(PROFILE, 'Get-Date', { timeoutMs: 15_000 })
    expect(calls[0]?.stdin).toContain('chcp.com 65001 > $null 2>&1')
    expect(calls[0]?.stdin).toContain("$ErrorActionPreference = 'Continue'")
    expect(calls[0]?.stdin).toContain('New-Object System.Text.UTF8Encoding $false')
    expect(calls[0]?.stdin).toContain('$OutputEncoding = $__sshMcpUtf8')
    expect(calls[0]?.stdin).toContain('[Console]::OutputEncoding = $__sshMcpUtf8')
    expect(calls[0]?.stdin).toContain('Get-Date')

    await runner.executeScript(PROFILE, 'Restart-Service Spooler', {
      timeoutMs: 15_000,
      stopOnError: true
    })
    expect(calls[1]?.stdin).toContain("$ErrorActionPreference = 'Stop'")
  })
})
