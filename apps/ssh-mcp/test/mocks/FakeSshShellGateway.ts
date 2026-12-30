import type {
  ISshFileTransfer,
  SftpListDirOptions,
  SftpListDirResult,
  SftpReadFileOptions,
  SftpReadFileResult,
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

export interface RecordedSftpRead {
  readonly profile: SshHostProfile
  readonly options: SftpReadFileOptions
}

export interface RecordedSftpListDir {
  readonly profile: SshHostProfile
  readonly options: SftpListDirOptions
}

export class FakeSshShellGateway {
  readonly executions: RecordedSshExecution[] = []
  readonly transfers: RecordedSftpTransfer[] = []
  readonly reads: RecordedSftpRead[] = []
  readonly dirListings: RecordedSftpListDir[] = []
  keychainReady = true
  nextResult: Partial<SshExecResult> = {}

  readonly executors: Readonly<Record<SshTargetOs, ShellExecutor>> = {
    windows: (req) => this.#record('powershell', req, 'WIN-01\n'),
    linux: (req) => this.#record('bash', req, 'linux-01\n')
  }

  readonly fileTransfer: ISshFileTransfer = {
    downloadFile: (profile, options) => this.#recordTransfer('download', profile, options),
    uploadFile: (profile, options) => this.#recordTransfer('upload', profile, options),
    readFile: (profile, options) => this.#recordRead(profile, options),
    listDir: (profile, options) => this.#recordListDir(profile, options)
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

  #recordRead(profile: SshHostProfile, options: SftpReadFileOptions): Promise<SftpReadFileResult> {
    this.reads.push({ profile, options })
    const fromLine = options.tail ? 91 : (options.fromLine ?? 1)
    const lines = Math.min(options.lines ?? 100, 2)
    return Promise.resolve({
      hostAlias: profile.alias,
      remotePath: options.remotePath,
      mode: options.tail ? 'tail' : 'range',
      fromLine,
      toLine: fromLine + lines - 1,
      linesReturned: lines,
      totalBytes: 256,
      hasMore: !options.tail,
      truncated: false,
      content: 'line-a\nline-b',
      durationMs: 8
    })
  }

  #recordListDir(profile: SshHostProfile, options: SftpListDirOptions): Promise<SftpListDirResult> {
    this.dirListings.push({ profile, options })
    return Promise.resolve({
      hostAlias: profile.alias,
      remotePath: options.remotePath,
      totalMatched: 2,
      returned: 2,
      truncated: false,
      entries: [
        { name: 'archive', type: 'directory', size: 0, modifiedAt: '2026-12-30T10:00:00.000Z' },
        { name: 'app.log', type: 'file', size: 2048, modifiedAt: '2026-12-30T12:00:00.000Z' }
      ],
      durationMs: 6
    })
  }
}
