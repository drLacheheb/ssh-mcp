import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'

import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Client, SFTPWrapper } from 'ssh2'

import {
  mapTransferError,
  openSftp,
  statLocalOptional,
  statRemote,
  streamWithHash,
  unlinkRemoteQuietly
} from './sftp-io'
import { performListDir } from './sftp-list'
import {
  assertTransferSizeLimit,
  DEFAULT_MAX_TRANSFER_BYTES,
  normalizeRemoteDirPath,
  normalizeRemotePath,
  validateGlobPattern,
  validateLocalPath
} from './sftp-path'
import { performReadFile } from './sftp-read'
import { createDefaultClient, type SshConnectionConfig, withSshClient } from './ssh-connection'
import type {
  ISshFileTransfer,
  SftpListDirOptions,
  SftpListDirResult,
  SftpReadFileOptions,
  SftpReadFileResult,
  SftpTransferOptions,
  SftpTransferResult,
  SshHostProfile
} from './types'

export interface Ssh2FileTransferOptions {
  readonly secrets: ISecretStore
  readonly cliName?: string | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly defaultTimeoutMs?: number | undefined
  readonly defaultMaxTransferBytes?: number | undefined
  readonly defaultMaxOutputBytes?: number | undefined
  readonly clientFactory?: (() => Client) | undefined
}

interface TransferRequest {
  readonly profile: SshHostProfile
  readonly remotePath: string
  readonly localPath: string
  readonly overwrite: boolean
  readonly maxBytes: number
  readonly timeoutMs: number
}

interface TransferSession extends TransferRequest {
  readonly startedAt: number
}

const DEFAULT_TRANSFER_TIMEOUT_MS = 60_000
const DEFAULT_READ_OUTPUT_BYTES = 16 * 1024
const MAX_READ_SCAN_BYTES = 10 * 1024 * 1024

async function checkLocalDownloadTarget(localPath: string, overwrite: boolean): Promise<boolean> {
  const existing = await statLocalOptional(localPath)
  if (!existing) {
    return false
  }
  if (!existing.isFile()) {
    throw new McpDomainError(
      'VALIDATION',
      `Local destination "${localPath}" is not a regular file path.`
    )
  }
  if (!overwrite) {
    throw new McpDomainError(
      'CONFLICT',
      `Local file "${localPath}" already exists.`,
      'Pass overwrite=true to replace it or choose a different localPath.'
    )
  }
  return true
}

async function checkLocalUploadSource(localPath: string, maxBytes: number): Promise<void> {
  const existing = await statLocalOptional(localPath)
  if (!existing) {
    throw new McpDomainError('NOT_FOUND', `Local file "${localPath}" does not exist.`)
  }
  if (!existing.isFile()) {
    throw new McpDomainError('VALIDATION', `Local path "${localPath}" is not a regular file.`)
  }
  assertTransferSizeLimit(existing.size, maxBytes, localPath)
}

async function performDownload(
  sftp: SFTPWrapper,
  ctx: TransferSession,
  overwritten: boolean
): Promise<SftpTransferResult> {
  const remoteStats = await statRemote(sftp, ctx.remotePath)
  if (!remoteStats) {
    throw new McpDomainError(
      'NOT_FOUND',
      `Remote file "${ctx.remotePath}" not found on ${ctx.profile.alias}.`
    )
  }
  if (!remoteStats.isFile()) {
    throw new McpDomainError('VALIDATION', `Remote path "${ctx.remotePath}" is not a regular file.`)
  }
  assertTransferSizeLimit(remoteStats.size, ctx.maxBytes, ctx.remotePath)

  await mkdir(path.dirname(ctx.localPath), { recursive: true })
  const tempPath = `${ctx.localPath}.ssh-mcp.tmp-${randomUUID()}`
  try {
    const result = await streamWithHash(
      sftp.createReadStream(ctx.remotePath),
      createWriteStream(tempPath),
      { maxBytes: ctx.maxBytes, timeoutMs: ctx.timeoutMs, label: ctx.remotePath }
    )
    await rename(tempPath, ctx.localPath)
    return {
      hostAlias: ctx.profile.alias,
      remotePath: ctx.remotePath,
      localPath: ctx.localPath,
      bytes: result.bytes,
      sha256: result.sha256,
      overwritten,
      durationMs: Date.now() - ctx.startedAt
    }
  } catch (error: unknown) {
    await rm(tempPath, { force: true })
    throw error
  }
}

async function performUpload(sftp: SFTPWrapper, ctx: TransferSession): Promise<SftpTransferResult> {
  const remoteStats = await statRemote(sftp, ctx.remotePath)
  if (remoteStats && !remoteStats.isFile()) {
    throw new McpDomainError(
      'VALIDATION',
      `Remote path "${ctx.remotePath}" is a directory or non-regular file.`
    )
  }
  if (remoteStats && !ctx.overwrite) {
    throw new McpDomainError(
      'CONFLICT',
      `Remote file "${ctx.remotePath}" already exists on ${ctx.profile.alias}.`,
      'Pass overwrite=true to replace it or choose a different remotePath.'
    )
  }
  try {
    const result = await streamWithHash(
      createReadStream(ctx.localPath),
      sftp.createWriteStream(ctx.remotePath),
      { maxBytes: ctx.maxBytes, timeoutMs: ctx.timeoutMs, label: ctx.localPath }
    )
    return {
      hostAlias: ctx.profile.alias,
      remotePath: ctx.remotePath,
      localPath: ctx.localPath,
      bytes: result.bytes,
      sha256: result.sha256,
      overwritten: Boolean(remoteStats),
      durationMs: Date.now() - ctx.startedAt
    }
  } catch (error: unknown) {
    if (!remoteStats) {
      await unlinkRemoteQuietly(sftp, ctx.remotePath)
    }
    throw error
  }
}

export class Ssh2FileTransfer implements ISshFileTransfer {
  readonly #connection: SshConnectionConfig
  readonly #defaultTimeoutMs: number
  readonly #defaultMaxTransferBytes: number
  readonly #defaultMaxOutputBytes: number

  constructor(options: Ssh2FileTransferOptions) {
    this.#connection = {
      secrets: options.secrets,
      cliName: options.cliName,
      connectTimeoutMs: options.connectTimeoutMs ?? 15_000,
      clientFactory: options.clientFactory ?? createDefaultClient
    }
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TRANSFER_TIMEOUT_MS
    this.#defaultMaxTransferBytes = options.defaultMaxTransferBytes ?? DEFAULT_MAX_TRANSFER_BYTES
    this.#defaultMaxOutputBytes = options.defaultMaxOutputBytes ?? DEFAULT_READ_OUTPUT_BYTES
  }

  async downloadFile(
    profile: SshHostProfile,
    options: SftpTransferOptions
  ): Promise<SftpTransferResult> {
    const req = this.#prepareRequest(profile, options)
    const overwritten = await checkLocalDownloadTarget(req.localPath, req.overwrite)
    return this.#withSftp(req, ({ sftp, startedAt }) =>
      performDownload(sftp, { ...req, startedAt }, overwritten)
    )
  }

  async uploadFile(
    profile: SshHostProfile,
    options: SftpTransferOptions
  ): Promise<SftpTransferResult> {
    const req = this.#prepareRequest(profile, options)
    await checkLocalUploadSource(req.localPath, req.maxBytes)
    return this.#withSftp(req, ({ sftp, startedAt }) => performUpload(sftp, { ...req, startedAt }))
  }

  readFile(profile: SshHostProfile, options: SftpReadFileOptions): Promise<SftpReadFileResult> {
    const remotePath = normalizeRemotePath(options.remotePath, profile.os)
    const timeoutMs = options.timeoutMs ?? this.#defaultTimeoutMs
    const maxOutputBytes = options.maxOutputBytes ?? this.#defaultMaxOutputBytes
    const maxScanBytes = Math.min(this.#defaultMaxTransferBytes, MAX_READ_SCAN_BYTES)
    return this.#withSftp({ profile, remotePath, timeoutMs }, ({ sftp, password, startedAt }) =>
      performReadFile(sftp, {
        profile,
        remotePath,
        fromLine: options.fromLine ?? 1,
        lines: options.lines ?? 100,
        tail: options.tail ?? false,
        maxOutputBytes,
        maxScanBytes,
        timeoutMs,
        password,
        startedAt
      })
    )
  }

  listDir(profile: SshHostProfile, options: SftpListDirOptions): Promise<SftpListDirResult> {
    const remotePath = normalizeRemoteDirPath(options.remotePath, profile.os)
    const glob = options.glob !== undefined ? validateGlobPattern(options.glob) : undefined
    const timeoutMs = options.timeoutMs ?? this.#defaultTimeoutMs
    return this.#withSftp({ profile, remotePath, timeoutMs }, ({ sftp, startedAt }) =>
      performListDir(sftp, {
        profile,
        remotePath,
        ...(glob !== undefined ? { glob } : {}),
        limit: options.limit ?? 100,
        sortBy: options.sortBy ?? 'name',
        timeoutMs,
        startedAt
      })
    )
  }

  #prepareRequest(profile: SshHostProfile, options: SftpTransferOptions): TransferRequest {
    return {
      profile,
      localPath: validateLocalPath(options.localPath),
      remotePath: normalizeRemotePath(options.remotePath, profile.os),
      overwrite: options.overwrite ?? false,
      maxBytes: options.maxTransferBytes ?? this.#defaultMaxTransferBytes,
      timeoutMs: options.timeoutMs ?? this.#defaultTimeoutMs
    }
  }

  #withSftp<T>(
    target: {
      readonly profile: SshHostProfile
      readonly remotePath: string
      readonly timeoutMs: number
    },
    action: (session: {
      readonly sftp: SFTPWrapper
      readonly password: string
      readonly startedAt: number
    }) => Promise<T>
  ): Promise<T> {
    return withSshClient(
      this.#connection,
      target.profile,
      async ({ client, password, startedAt }) => {
        const sftp = await openSftp(client, target.timeoutMs)
        try {
          return await action({ sftp, password, startedAt })
        } catch (error: unknown) {
          throw mapTransferError(error, target.remotePath, target.profile.alias)
        } finally {
          sftp.end()
        }
      }
    )
  }
}
