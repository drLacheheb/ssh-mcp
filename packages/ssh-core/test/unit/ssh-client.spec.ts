import { EventEmitter } from 'node:events'

import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Client } from 'ssh2'
import { describe, expect, it } from 'vitest'

import { DEFAULT_KEYCHAIN_SERVICE, type SshHostProfile } from '../../src'
import { Ssh2Transport } from '../../src/ssh-client'

const PROFILE: SshHostProfile = {
  alias: 'win-01',
  host: '192.0.2.10',
  port: 22,
  username: 'ops',
  os: 'windows',
  keychainService: DEFAULT_KEYCHAIN_SERVICE
}

function createSecretStore(secret: string): ISecretStore {
  return {
    getSecret: () => Promise.resolve(secret),
    hasSecret: () => Promise.resolve(true),
    setSecret: () => Promise.resolve(),
    deleteSecret: () => Promise.resolve(true)
  }
}

describe('Ssh2Transport', () => {
  it('survives follow-up socket errors after handshake timeout without uncaught crash', async () => {
    let destroyed = false
    const emitter = new EventEmitter()
    const fakeClient = Object.assign(emitter, {
      connect() {
        queueMicrotask(() => {
          emitter.emit('error', new Error('Timed out while waiting for handshake'))
        })
      },
      destroy() {
        destroyed = true
      },
      end() {
        emitter.emit('error', new Error('ECONNRESET after timeout'))
      }
    }) as unknown as Client

    const transport = new Ssh2Transport({
      secrets: createSecretStore('demo-pass'),
      clientFactory: () => fakeClient
    })

    await expect(transport.exec(PROFILE, { command: 'Get-Date' })).rejects.toThrow(McpDomainError)
    expect(destroyed).toBe(true)
  })

  it('rejects cleanly when TCP closes before handshake completes and supports testConnection', async () => {
    const createClient = (event: 'close' | 'ready') => {
      const emitter = new EventEmitter()
      return Object.assign(emitter, {
        connect() {
          queueMicrotask(() => {
            emitter.emit(event)
          })
        },
        destroy: () => undefined,
        end: () => undefined
      }) as unknown as Client
    }

    const closingTransport = new Ssh2Transport({
      secrets: createSecretStore('demo-pass'),
      clientFactory: () => createClient('close')
    })
    await expect(closingTransport.testConnection(PROFILE)).rejects.toThrow(McpDomainError)

    const okTransport = new Ssh2Transport({
      secrets: createSecretStore('demo-pass'),
      clientFactory: () => createClient('ready')
    })
    const result = await okTransport.testConnection(PROFILE)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('reports non-zero exitCode and signal note when remote process is killed by a signal', async () => {
    const emitter = new EventEmitter()
    const stream = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      end: () => undefined,
      close: () => undefined
    })
    const fakeClient = Object.assign(emitter, {
      connect() {
        queueMicrotask(() => {
          emitter.emit('ready')
        })
      },
      exec(_cmd: string, cb: (err: Error | undefined, ch: unknown) => void) {
        cb(undefined, stream)
        queueMicrotask(() => {
          stream.emit('close', null, 'KILL')
        })
      },
      destroy: () => undefined,
      end: () => undefined
    }) as unknown as Client

    const transport = new Ssh2Transport({
      secrets: createSecretStore('demo-pass'),
      clientFactory: () => fakeClient
    })

    const res = await transport.exec(PROFILE, { command: 'uptime' })
    expect(res.exitCode).toBe(128)
    expect(res.stderr).toContain('Process terminated by signal KILL.')
  })

  it('reports non-zero exitCode when SSH channel closes without exit status', async () => {
    const emitter = new EventEmitter()
    const stream = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(),
      end: () => undefined,
      close: () => undefined
    })
    const fakeClient = Object.assign(emitter, {
      connect() {
        queueMicrotask(() => {
          emitter.emit('ready')
        })
      },
      exec(_cmd: string, cb: (err: Error | undefined, ch: unknown) => void) {
        cb(undefined, stream)
        queueMicrotask(() => {
          stream.emit('close', null, undefined)
        })
      },
      destroy: () => undefined,
      end: () => undefined
    }) as unknown as Client

    const transport = new Ssh2Transport({
      secrets: createSecretStore('demo-pass'),
      clientFactory: () => fakeClient
    })

    const res = await transport.exec(PROFILE, { command: 'uptime' })
    expect(res.exitCode).toBe(1)
    expect(res.stderr).toContain('SSH channel closed without exit status.')
  })
})
