import { describe, expect, it } from 'vitest'

import { Ssh2FileTransfer } from '../../src/sftp-client'
import { buildFakeSftp, createSecretStore, LINUX_PROFILE, WIN_PROFILE } from './fake-sftp'

describe('Ssh2FileTransfer readFile', () => {
  it('reads line ranges, redacts secrets, handles UTF-16LE Windows logs, and supports tail mode', async () => {
    const utf16Log = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('boot\r\nready\r\ndone\r\n', 'utf16le')
    ])
    const linuxLog = Buffer.from('l1\nl2 demo-pass\nl3\nl4\nl5\n')
    const fake = buildFakeSftp({
      files: new Map([
        ['/var/log/app.log', linuxLog],
        ['/C:/Logs/error.log', utf16Log],
        ['/var/log/empty.log', Buffer.alloc(0)]
      ])
    })
    const transfer = new Ssh2FileTransfer({
      secrets: createSecretStore('demo-pass'),
      clientFactory: fake.clientFactory
    })

    const range = await transfer.readFile(LINUX_PROFILE, {
      remotePath: '/var/log/app.log',
      fromLine: 2,
      lines: 2
    })
    expect(range).toMatchObject({
      mode: 'range',
      fromLine: 2,
      toLine: 3,
      linesReturned: 2,
      hasMore: true,
      truncated: false,
      content: 'l2 [REDACTED]\nl3'
    })

    const tail = await transfer.readFile(LINUX_PROFILE, {
      remotePath: '/var/log/app.log',
      tail: true,
      lines: 2
    })
    expect(tail).toMatchObject({
      mode: 'tail',
      fromLine: 4,
      toLine: 5,
      linesReturned: 2,
      hasMore: false,
      content: 'l4\nl5'
    })

    const win = await transfer.readFile(WIN_PROFILE, {
      remotePath: 'C:\\Logs\\error.log',
      fromLine: 1,
      lines: 10
    })
    expect(win.remotePath).toBe('/C:/Logs/error.log')
    expect(win.content).toBe('boot\nready\ndone')

    const empty = await transfer.readFile(LINUX_PROFILE, { remotePath: '/var/log/empty.log' })
    expect(empty).toMatchObject({ linesReturned: 0, totalBytes: 0, content: '' })
  })

  it('rejects binary files, directories, and missing files in readFile', async () => {
    const fake = buildFakeSftp({
      files: new Map([['/usr/bin/app', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00])]]),
      dirs: new Set(['/var/log'])
    })
    const transfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: fake.clientFactory
    })

    await expect(
      transfer.readFile(LINUX_PROFILE, { remotePath: '/usr/bin/app' })
    ).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(
      transfer.readFile(LINUX_PROFILE, { remotePath: '/var/log' })
    ).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(
      transfer.readFile(LINUX_PROFILE, { remotePath: '/var/log/missing.log' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
