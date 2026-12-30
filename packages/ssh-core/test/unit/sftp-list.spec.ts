import { constants as fsConstants } from 'node:fs'

import type { FileEntryWithStats } from 'ssh2'
import { describe, expect, it } from 'vitest'

import { Ssh2FileTransfer } from '../../src/sftp-client'
import { buildFakeSftp, createSecretStore, LINUX_PROFILE, WIN_PROFILE } from './fake-sftp'

function makeEntry(
  filename: string,
  spec: { readonly kind: 'file' | 'dir' | 'symlink'; readonly size: number; readonly mtime: number }
): FileEntryWithStats {
  const modeByKind = {
    file: fsConstants.S_IFREG | 0o644,
    dir: fsConstants.S_IFDIR | 0o755,
    symlink: fsConstants.S_IFLNK | 0o777
  } as const
  return {
    filename,
    longname: filename,
    attrs: {
      mode: modeByKind[spec.kind],
      uid: 0,
      gid: 0,
      size: spec.size,
      atime: spec.mtime,
      mtime: spec.mtime
    } as FileEntryWithStats['attrs']
  }
}

describe('Ssh2FileTransfer listDir', () => {
  it('lists directories with sorting, glob filtering, dot exclusion, and limit capping', async () => {
    const entries: readonly FileEntryWithStats[] = [
      makeEntry('.', { kind: 'dir', size: 0, mtime: 100 }),
      makeEntry('..', { kind: 'dir', size: 0, mtime: 100 }),
      makeEntry('z.log', { kind: 'file', size: 100, mtime: 1_700_000_010 }),
      makeEntry('a.log', { kind: 'file', size: 500, mtime: 1_700_000_030 }),
      makeEntry('archive', { kind: 'dir', size: 0, mtime: 1_700_000_020 }),
      makeEntry('latest.link', { kind: 'symlink', size: 12, mtime: 1_700_000_040 })
    ]
    const fake = buildFakeSftp({
      dirs: new Set(['/var/log', '/C:/Logs']),
      dirEntries: new Map([
        ['/var/log', entries],
        [
          '/C:/Logs',
          [
            makeEntry('APP.LOG', { kind: 'file', size: 42, mtime: 1_700_000_000 }),
            makeEntry('note.txt', { kind: 'file', size: 10, mtime: 1_700_000_001 })
          ]
        ]
      ])
    })
    const transfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: fake.clientFactory
    })

    const byName = await transfer.listDir(LINUX_PROFILE, { remotePath: '/var/log/', limit: 2 })
    expect(byName).toMatchObject({
      remotePath: '/var/log',
      totalMatched: 4,
      returned: 2,
      truncated: true
    })
    expect(byName.entries.map((e) => `${e.type}:${e.name}`)).toEqual([
      'directory:archive',
      'file:a.log'
    ])

    const byModified = await transfer.listDir(LINUX_PROFILE, {
      remotePath: '/var/log',
      sortBy: 'modified'
    })
    expect(byModified.entries.map((e) => e.name)).toEqual([
      'latest.link',
      'a.log',
      'archive',
      'z.log'
    ])

    const bySize = await transfer.listDir(LINUX_PROFILE, {
      remotePath: '/var/log',
      glob: '*.log',
      sortBy: 'size'
    })
    expect(bySize.entries.map((e) => e.name)).toEqual(['a.log', 'z.log'])

    const winFiltered = await transfer.listDir(WIN_PROFILE, {
      remotePath: 'C:\\Logs\\',
      glob: '*.log'
    })
    expect(winFiltered.remotePath).toBe('/C:/Logs')
    expect(winFiltered.entries.map((e) => e.name)).toEqual(['APP.LOG'])
  })

  it('rejects missing dirs, regular files, permission errors, and premature SFTP closes', async () => {
    const fake = buildFakeSftp({
      files: new Map([['/var/log/app.log', Buffer.from('x')]])
    })
    const transfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: fake.clientFactory
    })
    await expect(
      transfer.listDir(LINUX_PROFILE, { remotePath: '/var/missing' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      transfer.listDir(LINUX_PROFILE, { remotePath: '/var/log/app.log' })
    ).rejects.toMatchObject({ code: 'VALIDATION' })

    const deniedFake = buildFakeSftp({
      dirs: new Set(['/root']),
      readdirError: Object.assign(new Error('Permission denied'), { code: 3 })
    })
    const deniedTransfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: deniedFake.clientFactory
    })
    await expect(
      deniedTransfer.listDir(LINUX_PROFILE, { remotePath: '/root' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const closingFake = buildFakeSftp({ dirs: new Set(['/var/log']), closeOnReaddir: true })
    const closingTransfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: closingFake.clientFactory
    })
    await expect(
      closingTransfer.listDir(LINUX_PROFILE, { remotePath: '/var/log', timeoutMs: 5_000 })
    ).rejects.toMatchObject({ code: 'NETWORK' })
  })
})
