import { constants as fsConstants } from 'node:fs'

import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { FileEntryWithStats, SFTPWrapper } from 'ssh2'

import { statRemote } from './sftp-io'
import { matchWildcardGlob } from './sftp-path'
import type {
  SftpDirEntry,
  SftpDirEntryType,
  SftpListDirResult,
  SftpListDirSort,
  SshHostProfile
} from './types'

export interface ListDirSession {
  readonly profile: SshHostProfile
  readonly remotePath: string
  readonly glob?: string | undefined
  readonly limit: number
  readonly sortBy: SftpListDirSort
  readonly timeoutMs: number
  readonly startedAt: number
}

interface RawEntryItem {
  readonly entry: SftpDirEntry
  readonly mtime: number
}

function classifyEntryType(mode: number): SftpDirEntryType {
  const kind = mode & fsConstants.S_IFMT
  if (kind === fsConstants.S_IFLNK) {
    return 'symlink'
  }
  if (kind === fsConstants.S_IFDIR) {
    return 'directory'
  }
  if (kind === fsConstants.S_IFREG) {
    return 'file'
  }
  return 'other'
}

function toRawEntryItem(raw: FileEntryWithStats): RawEntryItem {
  const mtime = raw.attrs.mtime > 0 ? raw.attrs.mtime : 0
  const modifiedAt = mtime > 0 ? new Date(mtime * 1000).toISOString() : undefined
  return {
    mtime,
    entry: {
      name: raw.filename,
      type: classifyEntryType(raw.attrs.mode),
      size: raw.attrs.size,
      ...(modifiedAt !== undefined ? { modifiedAt } : {})
    }
  }
}

function compareEntries(a: RawEntryItem, b: RawEntryItem, sortBy: SftpListDirSort): number {
  if (sortBy === 'modified' && a.mtime !== b.mtime) {
    return b.mtime - a.mtime
  }
  if (sortBy === 'size' && a.entry.size !== b.entry.size) {
    return b.entry.size - a.entry.size
  }
  if (sortBy === 'name' && a.entry.type !== b.entry.type) {
    if (a.entry.type === 'directory') {
      return -1
    }
    if (b.entry.type === 'directory') {
      return 1
    }
  }
  return a.entry.name.localeCompare(b.entry.name)
}

function readdirRemote(
  sftp: SFTPWrapper,
  remotePath: string,
  timeoutMs: number
): Promise<readonly FileEntryWithStats[]> {
  return new Promise((resolve, reject) => {
    let settled = false
    const onClose = () => {
      finish(new McpDomainError('NETWORK', 'SFTP session closed while reading directory.'))
    }
    const timer = setTimeout(() => {
      finish(
        new McpDomainError('NETWORK', `SFTP directory read timed out after ${String(timeoutMs)}ms.`)
      )
    }, timeoutMs)
    const finish = (outcome: Error | readonly FileEntryWithStats[]) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      sftp.off('close', onClose)
      if (outcome instanceof Error) {
        reject(outcome)
        return
      }
      resolve(outcome)
    }
    sftp.once('close', onClose)
    sftp.readdir(remotePath, (err, list) => {
      if (err) {
        finish(err)
        return
      }
      finish(list)
    })
  })
}

export async function performListDir(
  sftp: SFTPWrapper,
  ctx: ListDirSession
): Promise<SftpListDirResult> {
  const remoteStats = await statRemote(sftp, ctx.remotePath)
  if (!remoteStats) {
    throw new McpDomainError(
      'NOT_FOUND',
      `Remote directory "${ctx.remotePath}" not found on ${ctx.profile.alias}.`
    )
  }
  if (!remoteStats.isDirectory()) {
    throw new McpDomainError(
      'VALIDATION',
      `Remote path "${ctx.remotePath}" is not a directory.`,
      'Use ssh_read_file or ssh_download_file for regular files.'
    )
  }
  const rawList = await readdirRemote(sftp, ctx.remotePath, ctx.timeoutMs)
  const caseInsensitive = ctx.profile.os === 'windows'
  const matched = rawList
    .filter((item) => item.filename !== '.' && item.filename !== '..')
    .filter((item) => !ctx.glob || matchWildcardGlob(item.filename, ctx.glob, caseInsensitive))
    .map(toRawEntryItem)
    .sort((a, b) => compareEntries(a, b, ctx.sortBy))

  const sliced = matched.slice(0, ctx.limit).map((item) => item.entry)
  return {
    hostAlias: ctx.profile.alias,
    remotePath: ctx.remotePath,
    totalMatched: matched.length,
    returned: sliced.length,
    truncated: matched.length > sliced.length,
    entries: sliced,
    durationMs: Date.now() - ctx.startedAt
  }
}
