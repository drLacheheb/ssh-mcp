import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import {
  checkHostsKeychainStatus,
  normalizeRemoteDirPath,
  normalizeRemotePath,
  resolveAllowedHost,
  type SshHostProfile,
  validateGlobPattern,
  validateLocalPath
} from '@ssh-mcp/ssh-core'

import type {
  DownloadFileInput,
  FileTransferOutput,
  ListDirInput,
  ListDirOutput,
  ListHostsOutput,
  ReadFileInput,
  ReadFileOutput,
  RunReadOnlyInput,
  RunSshOutput,
  RunWriteInput,
  SshUseCases,
  SshUseCasesDeps,
  UploadFileInput
} from './types'

export type {
  DownloadFileInput,
  FileTransferOutput,
  IShellStrategy,
  ListDirInput,
  ListDirOutput,
  ListHostsOutput,
  ReadFileInput,
  ReadFileOutput,
  RunReadOnlyInput,
  RunSshOutput,
  RunWriteInput,
  ShellRunRequest,
  SshUseCases,
  SshUseCasesDeps,
  UploadFileInput
} from './types'

const EXEC_TIMEOUT_BOUNDS = { defaultSec: 30, minSec: 5, maxSec: 90 } as const
const TRANSFER_TIMEOUT_BOUNDS = { defaultSec: 60, minSec: 5, maxSec: 300 } as const
const DEFAULT_READ_LINES = 100
const MIN_READ_LINES = 1
const MAX_READ_LINES = 500
const DEFAULT_LIST_LIMIT = 100
const MIN_LIST_LIMIT = 1
const MAX_LIST_LIMIT = 500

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

function assertIntInRange(
  value: number,
  bounds: { readonly min: number; readonly max: number; readonly name: string }
): void {
  if (!Number.isInteger(value) || value < bounds.min || value > bounds.max) {
    throw new McpDomainError(
      'VALIDATION',
      `${bounds.name} must be an integer between ${String(bounds.min)} and ${String(bounds.max)}.`
    )
  }
}

function validateReadLineBounds(input: ReadFileInput): {
  readonly fromLine: number
  readonly lines: number
  readonly tail: boolean
} {
  const tail = input.tail ?? false
  if (tail && input.fromLine !== undefined) {
    throw new McpDomainError(
      'VALIDATION',
      'Cannot combine tail=true with fromLine.',
      'Pass tail=true alone to read the end of the file, or omit tail to read from fromLine.'
    )
  }
  const fromLine = input.fromLine ?? 1
  assertIntInRange(fromLine, { min: 1, max: Number.MAX_SAFE_INTEGER, name: 'fromLine' })
  const lines = input.lines ?? DEFAULT_READ_LINES
  assertIntInRange(lines, { min: MIN_READ_LINES, max: MAX_READ_LINES, name: 'lines' })
  return { fromLine, lines, tail }
}

function assertConfirmed(confirm: boolean, action: string, toolName: string): void {
  if (!confirm) {
    throw new McpDomainError(
      'VALIDATION',
      `${action} requires confirm=true.`,
      `Review the operation with the user and retry ${toolName} with confirm=true.`
    )
  }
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

async function runReadFile(deps: SshUseCasesDeps, input: ReadFileInput): Promise<ReadFileOutput> {
  const { fromLine, lines, tail } = validateReadLineBounds(input)
  const hosts = await deps.getHosts()
  const profile = resolveAllowedHost(hosts, input.host)
  const timeoutMs = resolveTimeoutMs(input.timeoutSeconds, EXEC_TIMEOUT_BOUNDS)
  const remotePath = normalizeRemotePath(input.path, profile.os)
  const result = await deps.fileTransfer.readFile(profile, {
    remotePath,
    fromLine,
    lines,
    tail,
    timeoutMs
  })

  return {
    host: profile.alias,
    os: profile.os,
    path: result.remotePath,
    mode: result.mode,
    ...(result.fromLine !== undefined ? { fromLine: result.fromLine } : {}),
    ...(result.toLine !== undefined ? { toLine: result.toLine } : {}),
    linesReturned: result.linesReturned,
    totalBytes: result.totalBytes,
    hasMore: result.hasMore,
    truncated: result.truncated,
    content: result.content,
    durationMs: result.durationMs
  }
}

async function runListDir(deps: SshUseCasesDeps, input: ListDirInput): Promise<ListDirOutput> {
  const limit = input.limit ?? DEFAULT_LIST_LIMIT
  assertIntInRange(limit, { min: MIN_LIST_LIMIT, max: MAX_LIST_LIMIT, name: 'limit' })
  const glob = input.glob !== undefined ? validateGlobPattern(input.glob) : undefined
  const hosts = await deps.getHosts()
  const profile = resolveAllowedHost(hosts, input.host)
  const timeoutMs = resolveTimeoutMs(input.timeoutSeconds, EXEC_TIMEOUT_BOUNDS)
  const remotePath = normalizeRemoteDirPath(input.path, profile.os)
  const result = await deps.fileTransfer.listDir(profile, {
    remotePath,
    ...(glob !== undefined ? { glob } : {}),
    limit,
    sortBy: input.sortBy ?? 'name',
    timeoutMs
  })

  return {
    host: profile.alias,
    os: profile.os,
    path: result.remotePath,
    totalMatched: result.totalMatched,
    returned: result.returned,
    truncated: result.truncated,
    entries: result.entries,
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
      assertConfirmed(input.confirm, 'Write execution', 'ssh_run_write')
      return runValidatedScript(deps, input, 'write')
    },

    downloadFile(input: DownloadFileInput): Promise<FileTransferOutput> {
      return runFileTransfer(deps, input, 'download')
    },

    uploadFile(input: UploadFileInput): Promise<FileTransferOutput> {
      assertConfirmed(input.confirm, 'File upload', 'ssh_upload_file')
      return runFileTransfer(deps, input, 'upload')
    },

    readFile(input: ReadFileInput): Promise<ReadFileOutput> {
      return runReadFile(deps, input)
    },

    listDir(input: ListDirInput): Promise<ListDirOutput> {
      return runListDir(deps, input)
    }
  }
}
