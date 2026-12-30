import type {
  ISshFileTransfer,
  SftpTransferOptions,
  SftpTransferResult,
  SshExecResult,
  SshHostProfile,
  SshTargetOs
} from '@ssh-mcp/ssh-core'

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

export interface RecordedSftpTransfer {
  readonly direction: 'download' | 'upload'
  readonly profile: SshHostProfile
  readonly options: SftpTransferOptions
}

export class FakeSshShellGateway {
  readonly executions: RecordedSshExecution[] = []
  readonly transfers: RecordedSftpTransfer[] = []
  keychainReady = true
  nextResult: Partial<SshExecResult> = {}

  readonly executors: Readonly<Record<SshTargetOs, ShellExecutor>> = {
    windows: (req) => this.#record('powershell', req, 'WIN-01\n'),
    linux: (req) => this.#record('bash', req, 'linux-01\n')
  }

  readonly fileTransfer: ISshFileTransfer = {
    downloadFile: (profile, options) => this.#recordTransfer('download', profile, options),
    uploadFile: (profile, options) => this.#recordTransfer('upload', profile, options)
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

  #recordTransfer(
    direction: 'download' | 'upload',
    profile: SshHostProfile,
    options: SftpTransferOptions
  ): Promise<SftpTransferResult> {
    this.transfers.push({ direction, profile, options })
    return Promise.resolve({
      hostAlias: profile.alias,
      remotePath: options.remotePath,
      localPath: options.localPath,
      bytes: 128,
      sha256: 'a'.repeat(64),
      overwritten: Boolean(options.overwrite),
      durationMs: 15
    })
  }
}
