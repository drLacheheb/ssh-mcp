import { EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'

import type { ISecretStore } from '@ssh-mcp/keychain'
import type { Client, FileEntryWithStats, SFTPWrapper } from 'ssh2'

import { DEFAULT_KEYCHAIN_SERVICE, type SshHostProfile } from '../../src'

export const LINUX_PROFILE: SshHostProfile = {
  alias: 'linux-01',
  host: '192.0.2.20',
  port: 22,
  username: 'deploy',
  os: 'linux',
  keychainService: DEFAULT_KEYCHAIN_SERVICE
}

export const WIN_PROFILE: SshHostProfile = {
  alias: 'win-01',
  host: '192.0.2.10',
  port: 22,
  username: 'ops',
  os: 'windows',
  keychainService: DEFAULT_KEYCHAIN_SERVICE
}

export interface FakeSftpConfig {
  readonly files?: Map<string, Buffer>
  readonly dirs?: Set<string>
  readonly dirEntries?: Map<string, readonly FileEntryWithStats[]>
  readonly readError?: Error
  readonly writeError?: Error
  readonly statError?: Error
  readonly readdirError?: Error
  readonly closeOnReaddir?: boolean
  readonly readChunkSize?: number
  readonly customReadStream?: (remotePath: string) => Readable
}

export function createSecretStore(secret = 'demo-pass'): ISecretStore {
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

function splitBufferChunks(slice: Buffer, chunkSize?: number): readonly Buffer[] {
  const size = chunkSize ?? slice.byteLength
  if (size <= 0 || slice.byteLength === 0) {
    return []
  }
  const chunks: Buffer[] = []
  for (let i = 0; i < slice.byteLength; i += size) {
    chunks.push(slice.subarray(i, Math.min(i + size, slice.byteLength)))
  }
  return chunks
}

function createFakeReadStream(files: Map<string, Buffer>, cfg: FakeSftpConfig) {
  return (remotePath: string, options?: { readonly start?: number; readonly end?: number }) => {
    if (cfg.customReadStream) {
      return cfg.customReadStream(remotePath)
    }
    if (cfg.readError) {
      return new Readable({
        read() {
          this.destroy(cfg.readError)
        }
      })
    }
    const full = files.get(remotePath) ?? Buffer.alloc(0)
    const start = options?.start ?? 0
    const end = options?.end !== undefined ? options.end + 1 : full.byteLength
    return Readable.from(splitBufferChunks(full.subarray(start, end), cfg.readChunkSize))
  }
}

function createFakeReaddir(emitter: EventEmitter, cfg: FakeSftpConfig) {
  return (remotePath: string, cb: (err?: Error, list?: readonly FileEntryWithStats[]) => void) => {
    if (cfg.closeOnReaddir) {
      queueMicrotask(() => {
        emitter.emit('close')
      })
      return
    }
    if (cfg.readdirError) {
      cb(cfg.readdirError)
      return
    }
    cb(undefined, cfg.dirEntries?.get(remotePath) ?? [])
  }
}

export function buildFakeSftp(cfg: FakeSftpConfig) {
  const files = cfg.files ?? new Map<string, Buffer>()
  const dirs = cfg.dirs ?? new Set<string>()
  const unlinked: string[] = []
  let ended = false

  const sftpEvents = new EventEmitter()
  const sftp = Object.assign(sftpEvents, {
    stat: createFakeStat(files, dirs, cfg.statError),
    readdir: createFakeReaddir(sftpEvents, cfg),
    createReadStream: createFakeReadStream(files, cfg),
    createWriteStream: createFakeWriteStream(files, cfg.writeError),
    unlink(remotePath: string, cb: (err?: Error) => void) {
      unlinked.push(remotePath)
      files.delete(remotePath)
      cb()
    },
    end() {
      ended = true
    }
  }) as unknown as SFTPWrapper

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
