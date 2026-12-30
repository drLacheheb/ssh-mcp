import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'

import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Client, SFTPWrapper } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'

import { DEFAULT_KEYCHAIN_SERVICE, type SshHostProfile } from '../../src'
import { Ssh2FileTransfer } from '../../src/sftp-client'

const LINUX_PROFILE: SshHostProfile = {
  alias: 'linux-01',
  host: '192.0.2.20',
  port: 22,
  username: 'deploy',
  os: 'linux',
  keychainService: DEFAULT_KEYCHAIN_SERVICE
}

const WIN_PROFILE: SshHostProfile = {
  alias: 'win-01',
  host: '192.0.2.10',
  port: 22,
  username: 'ops',
  os: 'windows',
  keychainService: DEFAULT_KEYCHAIN_SERVICE
}

interface FakeSftpConfig {
  readonly files?: Map<string, Buffer>
  readonly dirs?: Set<string>
  readonly readError?: Error
  readonly writeError?: Error
  readonly statError?: Error
}

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

function createSecretStore(secret = 'demo-pass'): ISecretStore {
  return {
    getSecret: () => Promise.resolve(secret),
    hasSecret: () => Promise.resolve(true),
    setSecret: () => Promise.resolve(),
    deleteSecret: () => Promise.resolve(true)
  }
}

function createFakeStat(files: Map<string, Buffer>, dirs: Set<string>, statError?: Error) {
  return (remotePath: string, cb: (err?: Error & { code?: number }, stats?: unknown) => void) => {
    if (statError) {
      cb(statError)
      return
    }
    if (dirs.has(remotePath)) {
      cb(undefined, { size: 0, isFile: () => false, isDirectory: () => true })
      return
    }
    const data = files.get(remotePath)
    if (!data) {
      cb(Object.assign(new Error('No such file'), { code: 2 }))
      return
    }
    cb(undefined, { size: data.byteLength, isFile: () => true, isDirectory: () => false })
  }
}

function createFakeWriteStream(files: Map<string, Buffer>, writeError?: Error) {
  return (remotePath: string) => {
    const chunks: Buffer[] = []
    return new Writable({
      write(chunk: Buffer, _enc, cb) {
        if (writeError) {
          cb(writeError)
          return
        }
        chunks.push(Buffer.from(chunk))
        cb()
      },
      final(cb) {
        files.set(remotePath, Buffer.concat(chunks))
        cb()
      }
    })
  }
}

function createFakeReadStream(files: Map<string, Buffer>, readError?: Error) {
  return (remotePath: string) => {
    if (readError) {
      return new Readable({
        read() {
          this.destroy(readError)
        }
      })
    }
    return Readable.from([files.get(remotePath) ?? Buffer.alloc(0)])
  }
}

function buildFakeSftp(cfg: FakeSftpConfig) {
  const files = cfg.files ?? new Map<string, Buffer>()
  const dirs = cfg.dirs ?? new Set<string>()
  const unlinked: string[] = []
  let ended = false

  const sftp = {
    stat: createFakeStat(files, dirs, cfg.statError),
    createReadStream: createFakeReadStream(files, cfg.readError),
    createWriteStream: createFakeWriteStream(files, cfg.writeError),
    unlink(remotePath: string, cb: (err?: Error) => void) {
      unlinked.push(remotePath)
      files.delete(remotePath)
      cb()
    },
    end() {
      ended = true
    }
  } as unknown as SFTPWrapper

  const clientFactory = () => {
    const emitter = new EventEmitter()
    return Object.assign(emitter, {
      connect() {
        queueMicrotask(() => {
          emitter.emit('ready')
        })
      },
      sftp(cb: (err: Error | undefined, wrapper: SFTPWrapper) => void) {
        cb(undefined, sftp)
      },
      destroy: () => undefined,
      end: () => undefined
    }) as unknown as Client
  }

  return { files, unlinked, isEnded: () => ended, clientFactory }
}

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ssh-mcp-sftp-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Ssh2FileTransfer downloadFile', () => {
  it('downloads atomically into nested dirs, verifies sha256, and honors overwrite flag', async () => {
    const dir = makeTempDir()
    const payload = Buffer.from('hello from remote server\n')
    const fake = buildFakeSftp({ files: new Map([['/var/log/app.log', payload]]) })
    const transfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: fake.clientFactory
    })

    const localPath = path.join(dir, 'nested', 'app.log')
    const first = await transfer.downloadFile(LINUX_PROFILE, {
      remotePath: '/var/log/app.log',
      localPath
    })
    expect(first).toMatchObject({
      hostAlias: 'linux-01',
      remotePath: '/var/log/app.log',
      localPath,
      bytes: payload.byteLength,
      sha256: sha256Hex(payload),
      overwritten: false
    })
    expect(readFileSync(localPath)).toEqual(payload)
    expect(fake.isEnded()).toBe(true)

    await expect(
      transfer.downloadFile(LINUX_PROFILE, { remotePath: '/var/log/app.log', localPath })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    const second = await transfer.downloadFile(LINUX_PROFILE, {
      remotePath: '/var/log/app.log',
      localPath,
      overwrite: true
    })
    expect(second.overwritten).toBe(true)
  })

  it('rejects missing files, directories, size limit violations, and cleans up temp files', async () => {
    const dir = makeTempDir()
    const big = Buffer.alloc(64, 0x41)
    const fake = buildFakeSftp({
      files: new Map([['/var/big.bin', big]]),
      dirs: new Set(['/var/logs'])
    })
    const transfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      defaultMaxTransferBytes: 32,
      clientFactory: fake.clientFactory
    })

    await expect(
      transfer.downloadFile(LINUX_PROFILE, {
        remotePath: '/var/missing.log',
        localPath: path.join(dir, 'a.log')
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })

    await expect(
      transfer.downloadFile(LINUX_PROFILE, {
        remotePath: '/var/logs',
        localPath: path.join(dir, 'dir.log')
      })
    ).rejects.toMatchObject({ code: 'VALIDATION' })

    await expect(
      transfer.downloadFile(LINUX_PROFILE, {
        remotePath: '/var/big.bin',
        localPath: path.join(dir, 'big.bin')
      })
    ).rejects.toMatchObject({ code: 'VALIDATION' })

    const errFake = buildFakeSftp({
      files: new Map([['/var/broken.log', Buffer.from('abc')]]),
      readError: new Error('stream reset')
    })
    const errTransfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: errFake.clientFactory
    })
    const target = path.join(dir, 'broken.log')
    await expect(
      errTransfer.downloadFile(LINUX_PROFILE, { remotePath: '/var/broken.log', localPath: target })
    ).rejects.toThrow(McpDomainError)
    expect(existsSync(target)).toBe(false)
    expect(readdirSync(dir).filter((name) => name.includes('.ssh-mcp.tmp-'))).toEqual([])
  })
})

describe('Ssh2FileTransfer uploadFile', () => {
  it('uploads to normalized Windows paths, verifies sha256, and honors overwrite flag', async () => {
    const dir = makeTempDir()
    const localPath = path.join(dir, 'config.json')
    const payload = Buffer.from('{"ok":true}\n')
    writeFileSync(localPath, payload)

    const fake = buildFakeSftp({})
    const transfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: fake.clientFactory
    })

    const first = await transfer.uploadFile(WIN_PROFILE, {
      localPath,
      remotePath: 'C:\\Temp\\config.json'
    })
    expect(first).toMatchObject({
      hostAlias: 'win-01',
      remotePath: '/C:/Temp/config.json',
      localPath,
      bytes: payload.byteLength,
      sha256: sha256Hex(payload),
      overwritten: false
    })
    expect(fake.files.get('/C:/Temp/config.json')).toEqual(payload)

    await expect(
      transfer.uploadFile(WIN_PROFILE, { localPath, remotePath: 'C:\\Temp\\config.json' })
    ).rejects.toMatchObject({ code: 'CONFLICT' })

    const second = await transfer.uploadFile(WIN_PROFILE, {
      localPath,
      remotePath: 'C:\\Temp\\config.json',
      overwrite: true
    })
    expect(second.overwritten).toBe(true)
  })

  it('maps SFTP permission errors, rejects bad targets, and unlinks failed new uploads', async () => {
    const dir = makeTempDir()
    const localPath = path.join(dir, 'small.txt')
    writeFileSync(localPath, 'hello')

    const deniedFake = buildFakeSftp({
      statError: Object.assign(new Error('Permission denied'), { code: 3 })
    })
    const deniedTransfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: deniedFake.clientFactory
    })
    await expect(
      deniedTransfer.uploadFile(LINUX_PROFILE, { localPath, remotePath: '/root/secret.txt' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const dirFake = buildFakeSftp({ dirs: new Set(['/tmp/folder']) })
    const dirTransfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      defaultMaxTransferBytes: 2,
      clientFactory: dirFake.clientFactory
    })
    await expect(
      dirTransfer.uploadFile(LINUX_PROFILE, {
        localPath: path.join(dir, 'missing.txt'),
        remotePath: '/tmp/out.txt'
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      dirTransfer.uploadFile(LINUX_PROFILE, { localPath, remotePath: '/tmp/out.txt' })
    ).rejects.toMatchObject({ code: 'VALIDATION' })

    const failFake = buildFakeSftp({ writeError: new Error('disk full') })
    const failTransfer = new Ssh2FileTransfer({
      secrets: createSecretStore(),
      clientFactory: failFake.clientFactory
    })
    await expect(
      failTransfer.uploadFile(LINUX_PROFILE, { localPath, remotePath: '/tmp/partial.txt' })
    ).rejects.toThrow(McpDomainError)
    expect(failFake.unlinked).toEqual(['/tmp/partial.txt'])
  })
})
