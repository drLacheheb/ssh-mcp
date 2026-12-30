import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import {
  checkHostsKeychainStatus,
  type ISshFileTransfer,
  normalizeRemotePath,
  resolveAllowedHost,
  type SshExecResult,
  type SshHostProfile,
  type SshHostStatus,
  type SshShellKind,
  type SshTargetOs,
  validateLocalPath
} from '@ssh-mcp/ssh-core'

const EXEC_TIMEOUT_BOUNDS = { defaultSec: 30, minSec: 5, maxSec: 90 } as const
const TRANSFER_TIMEOUT_BOUNDS = { defaultSec: 60, minSec: 5, maxSec: 300 } as const

export interface ShellRunRequest {
  readonly profile: SshHostProfile
  readonly script: string
  readonly mode: 'read' | 'write'
  readonly sudo: boolean
  readonly timeoutMs: number
}

export interface IShellStrategy {
  readonly shell: SshShellKind
  readonly label: string
  readonly supportsSudo: boolean
  validate(script: string, mode: 'read' | 'write'): Promise<string>
  execute(request: ShellRunRequest): Promise<SshExecResult>
}

export interface ListHostsOutput {
  readonly hosts: readonly SshHostStatus[]
}

export interface RunReadOnlyInput {
  readonly host: string
  readonly script: string
  readonly sudo?: boolean | undefined
  readonly timeoutSeconds?: number | undefined
}

export interface RunWriteInput extends RunReadOnlyInput {
  readonly confirm: boolean
}

export interface RunSshOutput {
  readonly host: string
  readonly os: SshTargetOs
  readonly shell: SshShellKind
  readonly mode: 'read' | 'write'
  readonly sudo: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly truncated: boolean
}

export interface DownloadFileInput {
  readonly host: string
  readonly remotePath: string
  readonly localPath: string
  readonly overwrite?: boolean | undefined
  readonly timeoutSeconds?: number | undefined
}

export interface UploadFileInput extends DownloadFileInput {
  readonly confirm: boolean
}

export interface FileTransferOutput {
  readonly host: string
  readonly os: SshTargetOs
  readonly direction: 'download' | 'upload'
  readonly remotePath: string
  readonly localPath: string
  readonly bytes: number
  readonly sha256: string
  readonly overwritten: boolean
  readonly durationMs: number
}

export interface SshUseCases {
  listHosts(): Promise<ListHostsOutput>
  runReadOnly(input: RunReadOnlyInput): Promise<RunSshOutput>
  runWrite(input: RunWriteInput): Promise<RunSshOutput>
  downloadFile(input: DownloadFileInput): Promise<FileTransferOutput>
  uploadFile(input: UploadFileInput): Promise<FileTransferOutput>
}

export interface SshUseCasesDeps {
  readonly getHosts: () => Promise<readonly SshHostProfile[]>
  readonly hasKeychainPassword: (profile: SshHostProfile) => Promise<boolean>
  readonly strategies: Readonly<Record<SshTargetOs, IShellStrategy>>
  readonly fileTransfer: ISshFileTransfer
}

function resolveTimeoutMs(
  timeoutSeconds: number | undefined,
  bounds: { readonly defaultSec: number; readonly minSec: number; readonly maxSec: number }
): number {
  const seconds = timeoutSeconds ?? bounds.defaultSec
  if (seconds < bounds.minSec || seconds > bounds.maxSec) {
    throw new McpDomainError(
      'VALIDATION',
      `timeoutSeconds must be between ${String(bounds.minSec)} and ${String(bounds.maxSec)}.`
    )
  }
  return seconds * 1000
}

async function validateWithHostContext(
  profile: SshHostProfile,
  shellLabel: string,
  validate: () => Promise<string>
): Promise<string> {
  try {
    return await validate()
  } catch (error: unknown) {
    if (error instanceof McpDomainError) {
      throw new McpDomainError(
        error.code,
        `Host "${profile.alias}" (${profile.os}/${shellLabel}): ${error.message}`,
        error.recoveryHint
      )
    }
    throw error
  }
}

async function runValidatedScript(
  deps: SshUseCasesDeps,
  input: RunReadOnlyInput,
  mode: 'read' | 'write'
): Promise<RunSshOutput> {
  const hosts = await deps.getHosts()
  const profile = resolveAllowedHost(hosts, input.host)
  const timeoutMs = resolveTimeoutMs(input.timeoutSeconds, EXEC_TIMEOUT_BOUNDS)
  const useSudo = input.sudo ?? false
  const strategy = deps.strategies[profile.os]

  if (useSudo && !strategy.supportsSudo) {
    throw new McpDomainError(
      'VALIDATION',
      `sudo=true is not supported on ${profile.os} host "${profile.alias}".`
    )
  }

  const validatedScript = await validateWithHostContext(profile, strategy.label, () =>
    strategy.validate(input.script, mode)
  )
  const result = await strategy.execute({
    profile,
    script: validatedScript,
    mode,
    sudo: useSudo,
    timeoutMs
  })

  return {
    host: profile.alias,
    os: profile.os,
    shell: strategy.shell,
    mode,
    sudo: useSudo,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs: result.durationMs,
    truncated: result.truncated
  }
}

async function runFileTransfer(
  deps: SshUseCasesDeps,
  input: DownloadFileInput,
  direction: 'download' | 'upload'
): Promise<FileTransferOutput> {
  const hosts = await deps.getHosts()
  const profile = resolveAllowedHost(hosts, input.host)
  const timeoutMs = resolveTimeoutMs(input.timeoutSeconds, TRANSFER_TIMEOUT_BOUNDS)
  const localPath = validateLocalPath(input.localPath)
  const remotePath = normalizeRemotePath(input.remotePath, profile.os)
  const transferOptions = {
    remotePath,
    localPath,
    overwrite: input.overwrite ?? false,
    timeoutMs
  }
  const result =
    direction === 'download'
      ? await deps.fileTransfer.downloadFile(profile, transferOptions)
      : await deps.fileTransfer.uploadFile(profile, transferOptions)

  return {
    host: profile.alias,
    os: profile.os,
    direction,
    remotePath: result.remotePath,
    localPath: result.localPath,
    bytes: result.bytes,
    sha256: result.sha256,
    overwritten: result.overwritten,
    durationMs: result.durationMs
  }
}

export function createSshUseCases(deps: SshUseCasesDeps): SshUseCases {
  return {
    async listHosts(): Promise<ListHostsOutput> {
      const configuredHosts = await deps.getHosts()
      const hosts = await checkHostsKeychainStatus(
        configuredHosts,
        deps.hasKeychainPassword,
        'ssh-mcp'
      )
      return { hosts }
    },

    runReadOnly(input: RunReadOnlyInput): Promise<RunSshOutput> {
      return runValidatedScript(deps, input, 'read')
    },

    runWrite(input: RunWriteInput): Promise<RunSshOutput> {
      if (!input.confirm) {
        throw new McpDomainError(
          'VALIDATION',
          'Write execution requires confirm=true.',
          'Review the script with the user and retry ssh_run_write with confirm=true.'
        )
      }
      return runValidatedScript(deps, input, 'write')
    },

    downloadFile(input: DownloadFileInput): Promise<FileTransferOutput> {
      return runFileTransfer(deps, input, 'download')
    },

    uploadFile(input: UploadFileInput): Promise<FileTransferOutput> {
      if (!input.confirm) {
        throw new McpDomainError(
          'VALIDATION',
          'File upload requires confirm=true.',
          'Review the local and remote paths with the user and retry ssh_upload_file with confirm=true.'
        )
      }
      return runFileTransfer(deps, input, 'upload')
    }
  }
}
