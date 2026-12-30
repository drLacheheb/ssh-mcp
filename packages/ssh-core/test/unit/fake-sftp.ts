import { EventEmitter } from 'node:events'
import { Readable, Writable } from 'node:stream'

import type { ISecretStore } from '@ssh-mcp/keychain'
import type { Client, SFTPWrapper } from 'ssh2'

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
  readonly readError?: Error
  readonly writeError?: Error
  readonly statError?: Error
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

function createFakeReadStream(files: Map<string, Buffer>, readError?: Error) {
  return (remotePath: string, options?: { readonly start?: number; readonly end?: number }) => {
    if (readError) {
      return new Readable({
        read() {
          this.destroy(readError)
        }
      })
    }
    const full = files.get(remotePath) ?? Buffer.alloc(0)
    const start = options?.start ?? 0
    const end = options?.end !== undefined ? options.end + 1 : full.byteLength
    return Readable.from([full.subarray(start, end)])
  }
}

export function buildFakeSftp(cfg: FakeSftpConfig) {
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
