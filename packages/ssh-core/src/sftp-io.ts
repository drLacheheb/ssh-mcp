import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { type Readable, Transform, type Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Client, SFTPWrapper, Stats } from 'ssh2'

import { swallowError } from './ssh-connection'

const SFTP_NO_SUCH_FILE = 2
const SFTP_PERMISSION_DENIED = 3
const UNLINK_CLEANUP_TIMEOUT_MS = 2_000

function getErrorCode(error: unknown): unknown {
  return error && typeof error === 'object'
    ? (error as { readonly code?: unknown }).code
    : undefined
}

export function isNoSuchFileError(error: unknown): boolean {
  const code = getErrorCode(error)
  return code === 'ENOENT' || code === SFTP_NO_SUCH_FILE
}

export function mapTransferError(error: unknown, remotePath: string, alias: string): unknown {
  if (error instanceof McpDomainError) {
    return error
  }
  const code = getErrorCode(error)
  if (code === SFTP_PERMISSION_DENIED || code === 'EACCES' || code === 'EPERM') {
    return new McpDomainError(
      'FORBIDDEN',
      `Permission denied while transferring "${remotePath}" on ${alias}.`,
      'Check local and remote file permissions or choose a writable path.'
    )
  }
  if (code === SFTP_NO_SUCH_FILE) {
    return new McpDomainError(
      'NOT_FOUND',
      `Remote path "${remotePath}" or its parent directory was not found on ${alias}.`,
      'Verify the remote file or parent directory exists before transferring.'
    )
  }
  if (code === 'ENOTDIR' || code === 'EISDIR') {
    const message = error instanceof Error ? error.message : String(error)
    return new McpDomainError('VALIDATION', `Invalid file path during transfer: ${message}`)
  }
  return error
}

function handleLateSftp(err: Error | undefined, sftp: SFTPWrapper): void {
  if (!err) {
    sftp.on('error', swallowError)
    sftp.end()
  }
}

function attachSftpErrorGuards(client: Client, fail: (err: Error) => void): () => void {
  const onError = (err: Error) => {
    fail(err)
  }
  const onClose = () => {
    fail(new Error('SSH connection closed while opening SFTP subsystem'))
  }
  client.once('error', onError)
  client.once('close', onClose)
  return () => {
    client.off('error', onError)
    client.off('close', onClose)
  }
}

export function openSftp(client: Client, timeoutMs: number): Promise<SFTPWrapper> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (cb: () => void) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      detach()
      cb()
    }
    const fail = (err: Error) => {
      finish(() => {
        reject(err)
      })
    }
    const timer = setTimeout(() => {
      fail(new McpDomainError('NETWORK', `SFTP subsystem timed out after ${String(timeoutMs)}ms.`))
    }, timeoutMs)
    const detach = attachSftpErrorGuards(client, fail)
    client.sftp((err, sftp) => {
      if (settled) {
        handleLateSftp(err, sftp)
        return
      }
      if (err) {
        fail(err)
        return
      }
      finish(() => {
        sftp.on('error', swallowError)
        resolve(sftp)
      })
    })
  })
}

export function statRemote(sftp: SFTPWrapper, remotePath: string): Promise<Stats | undefined> {
  return new Promise((resolve, reject) => {
    sftp.stat(remotePath, (err, stats) => {
      if (err) {
        if (isNoSuchFileError(err)) {
          resolve(undefined)
          return
        }
        reject(err)
        return
      }
      resolve(stats)
    })
  })
}

export function unlinkRemoteQuietly(sftp: SFTPWrapper, remotePath: string): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const done = () => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(done, UNLINK_CLEANUP_TIMEOUT_MS)
    timer.unref()
    try {
      sftp.unlink(remotePath, () => {
        done()
      })
    } catch {
      done()
    }
  })
}

export async function statLocalOptional(localPath: string) {
  try {
    return await stat(localPath)
  } catch (error: unknown) {
    if (isNoSuchFileError(error)) {
      return undefined
    }
    throw error
  }
}

export async function streamWithHash(
  source: Readable,
  destination: Writable,
  limits: { readonly maxBytes: number; readonly timeoutMs: number; readonly label: string }
): Promise<{ readonly bytes: number; readonly sha256: string }> {
  const hash = createHash('sha256')
  let bytes = 0
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.byteLength
      if (bytes > limits.maxBytes) {
        callback(
          new McpDomainError(
            'VALIDATION',
            `Transfer of "${limits.label}" exceeded the ${String(limits.maxBytes)}-byte limit.`
          )
        )
        return
      }
      hash.update(chunk)
      callback(null, chunk)
    }
  })

  const signal = AbortSignal.timeout(limits.timeoutMs)
  try {
    await pipeline(source, meter, destination, { signal })
  } catch (error: unknown) {
    if (signal.aborted) {
      throw new McpDomainError(
        'NETWORK',
        `SFTP transfer timed out after ${String(limits.timeoutMs)}ms.`
      )
    }
    throw error
  }
  return { bytes, sha256: hash.digest('hex') }
}
