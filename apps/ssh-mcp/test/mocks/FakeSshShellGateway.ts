import type { SshExecResult, SshHostProfile, SshTargetOs } from '@ssh-mcp/ssh-core'

import type { ShellRunRequest } from '../../src/application/use-cases'
import type { ShellExecutor } from '../../src/container'

export interface RecordedSshExecution {
  readonly shell: 'powershell' | 'bash'
  readonly profile: SshHostProfile
  readonly validatedScript: string
  readonly timeoutMs: number
  readonly sudo: boolean
  readonly strict: boolean
}

export class FakeSshShellGateway {
  readonly executions: RecordedSshExecution[] = []
  keychainReady = true
  nextResult: Partial<SshExecResult> = {}

  readonly executors: Readonly<Record<SshTargetOs, ShellExecutor>> = {
    windows: (req) => this.#record('powershell', req, 'WIN-01\n'),
    linux: (req) => this.#record('bash', req, 'linux-01\n')
  }

  hasKeychainPassword = (_profile: SshHostProfile): Promise<boolean> =>
    Promise.resolve(this.keychainReady)

  #record(
    shell: 'powershell' | 'bash',
    req: ShellRunRequest,
    defaultStdout: string
  ): Promise<SshExecResult> {
    this.executions.push({
      shell,
      profile: req.profile,
      validatedScript: req.script,
      timeoutMs: req.timeoutMs,
      sudo: req.sudo,
      strict: req.mode === 'write'
    })
    return Promise.resolve({
      hostAlias: req.profile.alias,
      exitCode: this.nextResult.exitCode ?? 0,
      stdout: this.nextResult.stdout ?? defaultStdout,
      stderr: this.nextResult.stderr ?? '',
      durationMs: this.nextResult.durationMs ?? 12,
      truncated: this.nextResult.truncated ?? false
    })
  }
}
