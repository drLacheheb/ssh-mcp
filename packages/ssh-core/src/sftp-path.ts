import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'

import type { SshTargetOs } from './types'

export const DEFAULT_MAX_TRANSFER_BYTES = 50 * 1024 * 1024

const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/
const NORMALIZED_WINDOWS_SFTP_PATH = /^\/[A-Za-z]:\/.+/
const NORMALIZED_WINDOWS_SFTP_DIR = /^\/[A-Za-z]:\/.*$/
const MAX_GLOB_LENGTH = 128

function assertBasicPath(raw: string, label: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new McpDomainError('VALIDATION', `${label} must not be empty.`)
  }
  if (trimmed.includes('\0')) {
    throw new McpDomainError('VALIDATION', `${label} must not contain null bytes.`)
  }
  if (trimmed.split(/[\\/]/).includes('..')) {
    throw new McpDomainError(
      'VALIDATION',
      `${label} must not contain ".." path traversal segments.`
    )
  }
  return trimmed
}

export function validateLocalPath(raw: string): string {
  const trimmed = assertBasicPath(raw, 'localPath')
  if (!trimmed.startsWith('/') && !WINDOWS_DRIVE_PREFIX.test(trimmed)) {
    throw new McpDomainError(
      'VALIDATION',
      `localPath must be an absolute path: "${trimmed}".`,
      'Pass a full local path such as /tmp/file.log or C:\\Temp\\file.log.'
    )
  }
  if (trimmed.endsWith('/') || trimmed.endsWith('\\')) {
    throw new McpDomainError(
      'VALIDATION',
      `localPath must be a file path, not a directory: "${trimmed}".`,
      'Include a filename at the end of localPath.'
    )
  }
  return trimmed
}

export function normalizeRemotePath(raw: string, os: SshTargetOs): string {
  const trimmed = assertBasicPath(raw, 'remotePath')
  if (os === 'windows') {
    const slashed = trimmed.replaceAll('\\', '/')
    const normalized = WINDOWS_DRIVE_PREFIX.test(slashed) ? `/${slashed}` : slashed
    if (!NORMALIZED_WINDOWS_SFTP_PATH.test(normalized) || normalized.endsWith('/')) {
      throw new McpDomainError(
        'VALIDATION',
        `Windows remotePath must be an absolute drive file path: "${trimmed}".`,
        'Use a full file path such as C:/Logs/app.log or C:\\Logs\\app.log.'
      )
    }
    return normalized
  }
  if (!trimmed.startsWith('/') || trimmed === '/' || trimmed.endsWith('/')) {
    throw new McpDomainError(
      'VALIDATION',
      `Linux remotePath must be an absolute file path: "${trimmed}".`,
      'Use a full file path such as /var/log/app.log.'
    )
  }
  return trimmed
}

export function normalizeRemoteDirPath(raw: string, os: SshTargetOs): string {
  const trimmed = assertBasicPath(raw, 'path')
  if (os === 'windows') {
    const slashed = trimmed.replaceAll('\\', '/')
    const prefixed = WINDOWS_DRIVE_PREFIX.test(slashed) ? `/${slashed}` : slashed
    if (!NORMALIZED_WINDOWS_SFTP_DIR.test(prefixed)) {
      throw new McpDomainError(
        'VALIDATION',
        `Windows directory path must be an absolute drive path: "${trimmed}".`,
        'Use a full path such as C:/Logs, C:\\Logs, or C:\\.'
      )
    }
    const stripped = prefixed.replace(/\/+$/, '')
    return stripped.length === 3 ? `${stripped}/` : stripped
  }
  if (!trimmed.startsWith('/')) {
    throw new McpDomainError(
      'VALIDATION',
      `Linux directory path must be an absolute path: "${trimmed}".`,
      'Use a full path such as /var/log or /.'
    )
  }
  const stripped = trimmed.replace(/\/+$/, '')
  return stripped.length === 0 ? '/' : stripped
}

export function validateGlobPattern(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    throw new McpDomainError('VALIDATION', 'glob must not be empty.')
  }
  if (trimmed.length > MAX_GLOB_LENGTH) {
    throw new McpDomainError(
      'VALIDATION',
      `glob exceeds maximum length (${String(MAX_GLOB_LENGTH)} chars).`
    )
  }
  if (trimmed.includes('\0') || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new McpDomainError(
      'VALIDATION',
      'glob must match filenames only and must not contain path separators or null bytes.'
    )
  }
  return trimmed
}

function matchGlobChars(text: string, pat: string): boolean {
  let ti = 0
  let pi = 0
  let starIdx = -1
  let matchIdx = 0

  while (ti < text.length) {
    const ch = pat[pi]
    if (ch === '?' || ch === text[ti]) {
      ti += 1
      pi += 1
    } else if (ch === '*') {
      starIdx = pi
      matchIdx = ti
      pi += 1
    } else if (starIdx !== -1) {
      pi = starIdx + 1
      matchIdx += 1
      ti = matchIdx
    } else {
      return false
    }
  }
  while (pat[pi] === '*') {
    pi += 1
  }
  return pi === pat.length
}

export function matchWildcardGlob(
  name: string,
  pattern: string,
  caseInsensitive: boolean
): boolean {
  if (caseInsensitive) {
    return matchGlobChars(name.toLowerCase(), pattern.toLowerCase())
  }
  return matchGlobChars(name, pattern)
}

export function assertTransferSizeLimit(sizeBytes: number, maxBytes: number, label: string): void {
  if (sizeBytes > maxBytes) {
    throw new McpDomainError(
      'VALIDATION',
      `File "${label}" is ${String(sizeBytes)} bytes, exceeding the ${String(maxBytes)}-byte transfer limit.`,
      'Choose a smaller file or raise SSH_MAX_TRANSFER_BYTES in the server environment.'
    )
  }
}
