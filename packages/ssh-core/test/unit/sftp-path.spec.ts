import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import {
  assertTransferSizeLimit,
  DEFAULT_MAX_TRANSFER_BYTES,
  matchWildcardGlob,
  normalizeRemoteDirPath,
  normalizeRemotePath,
  validateGlobPattern,
  validateLocalPath
} from '../../src/sftp-path'

describe('sftp-path validation and normalization', () => {
  it('validates absolute local file paths and rejects traversal, relative, or directory paths', () => {
    expect(validateLocalPath('/tmp/app.log')).toBe('/tmp/app.log')
    expect(validateLocalPath('  C:\\Temp\\app.log  ')).toBe('C:\\Temp\\app.log')

    for (const bad of [
      '',
      '   ',
      'relative/file.txt',
      '/tmp/../etc/passwd',
      '/tmp/a\0b',
      '/tmp/'
    ]) {
      expect(() => validateLocalPath(bad)).toThrow(McpDomainError)
    }
    expect(() => validateLocalPath('C:\\Temp\\')).toThrow(McpDomainError)
  })

  it('normalizes Windows remote paths to POSIX SFTP drive format and rejects invalid paths', () => {
    expect(normalizeRemotePath('C:\\Logs\\app.log', 'windows')).toBe('/C:/Logs/app.log')
    expect(normalizeRemotePath('D:/Backup/db.bak', 'windows')).toBe('/D:/Backup/db.bak')
    expect(normalizeRemotePath('/C:/ProgramData/app.cfg', 'windows')).toBe(
      '/C:/ProgramData/app.cfg'
    )

    for (const bad of [
      '/var/log/app.log',
      'C:\\',
      '/C:/',
      'C:\\Logs\\',
      'Logs\\app.log',
      'C:app.log',
      'C:\\Logs\\..\\secret.txt'
    ]) {
      expect(() => normalizeRemotePath(bad, 'windows')).toThrow(McpDomainError)
    }
  })

  it('validates Linux absolute remote file paths and rejects root, directories, and traversal', () => {
    expect(normalizeRemotePath('/var/log/nginx/access.log', 'linux')).toBe(
      '/var/log/nginx/access.log'
    )
    for (const bad of ['/', '/var/log/', 'relative.log', '/var/../etc/passwd', '/tmp/bad\0name']) {
      expect(() => normalizeRemotePath(bad, 'linux')).toThrow(McpDomainError)
    }
  })

  it('enforces transfer byte size limits', () => {
    expect(DEFAULT_MAX_TRANSFER_BYTES).toBe(50 * 1024 * 1024)
    expect(() => {
      assertTransferSizeLimit(1024, 1024, '/tmp/file.bin')
    }).not.toThrow()
    expect(() => {
      assertTransferSizeLimit(1025, 1024, '/tmp/file.bin')
    }).toThrow(McpDomainError)
  })

  it('normalizes Windows and Linux remote directory paths including roots and trailing slashes', () => {
    expect(normalizeRemoteDirPath('C:\\', 'windows')).toBe('/C:/')
    expect(normalizeRemoteDirPath('C:/Logs/', 'windows')).toBe('/C:/Logs')
    expect(normalizeRemoteDirPath('/C:/ProgramData/App/', 'windows')).toBe('/C:/ProgramData/App')
    expect(normalizeRemoteDirPath('/', 'linux')).toBe('/')
    expect(normalizeRemoteDirPath('/var/log/', 'linux')).toBe('/var/log')

    for (const bad of ['C:Logs', 'Logs', '/var/log', 'C:\\Logs\\..\\secret']) {
      expect(() => normalizeRemoteDirPath(bad, 'windows')).toThrow(McpDomainError)
    }
    for (const bad of ['var/log', '/var/../etc', '', '/tmp/a\0b']) {
      expect(() => normalizeRemoteDirPath(bad, 'linux')).toThrow(McpDomainError)
    }
  })

  it('validates and matches wildcard globs with case sensitivity options', () => {
    expect(validateGlobPattern('  *.log  ')).toBe('*.log')
    for (const bad of ['', '   ', 'dir/*.log', 'dir\\*.log', 'a\0b', 'a'.repeat(129)]) {
      expect(() => validateGlobPattern(bad)).toThrow(McpDomainError)
    }

    expect(matchWildcardGlob('app-01.log', 'app-??.log', false)).toBe(true)
    expect(matchWildcardGlob('APP.LOG', '*.log', false)).toBe(false)
    expect(matchWildcardGlob('APP.LOG', '*.log', true)).toBe(true)
    expect(matchWildcardGlob('error.txt', '*.log', true)).toBe(false)
  })
})
