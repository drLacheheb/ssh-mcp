import type { BashExecOptions } from '@ssh-mcp/bash-core'
import type { PowerShellExecOptions } from '@ssh-mcp/powershell-core'
import type { SshExecResult, SshHostProfile } from '@ssh-mcp/ssh-core'

import type { ISshShellGateway } from '../../src/application/use-cases'

export interface RecordedSshExecution {
  readonly shell: 'powershell' | 'bash'
  readonly profile: SshHostProfile
  readonly validatedScript: string
  readonly timeoutMs: number
  readonly sudo: boolean
  readonly strict: boolean
}

export class FakeSshShellGateway implements ISshShellGateway {
  readonly executions: RecordedSshExecution[] = []
  keychainReady = true
  nextResult: Partial<SshExecResult> = {}

  executePowerShell(
    profile: SshHostProfile,
    validatedScript: string,
    options: PowerShellExecOptions
  ): Promise<SshExecResult> {
    this.executions.push({
      shell: 'powershell',
      profile,
      validatedScript,
      timeoutMs: options.timeoutMs,
      sudo: false,
      strict: options.stopOnError ?? false
    })
    return Promise.resolve(this.#result(profile, 'WIN-01\n'))
  }

  executeBash(
    profile: SshHostProfile,
    validatedScript: string,
    options: BashExecOptions
  ): Promise<SshExecResult> {
    this.executions.push({
      shell: 'bash',
      profile,
      validatedScript,
      timeoutMs: options.timeoutMs,
      sudo: options.sudo ?? false,
      strict: options.strict ?? false
    })
    return Promise.resolve(this.#result(profile, 'linux-01\n'))
  }

  hasKeychainPassword(_profile: SshHostProfile): Promise<boolean> {
    return Promise.resolve(this.keychainReady)
  }

  #result(profile: SshHostProfile, defaultStdout: string): SshExecResult {
    return {
      hostAlias: profile.alias,
      exitCode: this.nextResult.exitCode ?? 0,
      stdout: this.nextResult.stdout ?? defaultStdout,
      stderr: this.nextResult.stderr ?? '',
      durationMs: this.nextResult.durationMs ?? 12,
      truncated: this.nextResult.truncated ?? false
    }
  }
}
