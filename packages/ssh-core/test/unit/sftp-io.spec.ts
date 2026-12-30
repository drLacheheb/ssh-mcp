import { EventEmitter } from 'node:events'

import type { Client, SFTPWrapper } from 'ssh2'
import { describe, expect, it } from 'vitest'

import { openSftp, unlinkRemoteQuietly } from '../../src/sftp-io'

describe('sftp-io resilience', () => {
  it('attaches an error listener to opened SFTP handles and closes late handles after timeout', async () => {
    const sftpOk = Object.assign(new EventEmitter(), {
      end: () => undefined
    }) as unknown as SFTPWrapper
    const okClient = Object.assign(new EventEmitter(), {
      sftp(cb: (err: Error | undefined, wrapper: SFTPWrapper) => void) {
        cb(undefined, sftpOk)
      }
    }) as unknown as Client

    const handle = await openSftp(okClient, 1_000)
    expect(() => {
      handle.emit('error', new Error('late socket reset'))
    }).not.toThrow()

    let lateEnded = false
    let capturedCb: ((err: Error | undefined, wrapper: SFTPWrapper) => void) | undefined
    const slowClient = Object.assign(new EventEmitter(), {
      sftp(cb: (err: Error | undefined, wrapper: SFTPWrapper) => void) {
        capturedCb = cb
      }
    }) as unknown as Client

    await expect(openSftp(slowClient, 10)).rejects.toMatchObject({ code: 'NETWORK' })
    const lateSftp = Object.assign(new EventEmitter(), {
      end: () => {
        lateEnded = true
      }
    }) as unknown as SFTPWrapper
    capturedCb?.(undefined, lateSftp)
    expect(lateEnded).toBe(true)
  })

  it('resolves unlinkRemoteQuietly even when sftp.unlink throws synchronously', async () => {
    const brokenSftp = {
      unlink() {
        throw new Error('channel closed')
      }
    } as unknown as SFTPWrapper

    await expect(unlinkRemoteQuietly(brokenSftp, '/tmp/partial.txt')).resolves.toBeUndefined()
  })
})
