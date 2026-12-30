import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { type Readable, Transform, type Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Client, SFTPWrapper, Stats } from 'ssh2'

const SFTP_NO_SUCH_FILE = 2
const SFTP_PERMISSION_DENIED = 3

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

export function openSftp(client: Client, timeoutMs: number): Promise<SFTPWrapper> {
  return new Promise((resolve, reject) => {
    const finish = (cb: () => void) => {
      clearTimeout(timer)
      client.off('error', onError)
      client.off('close', onClose)
      cb()
    }
    const timer = setTimeout(() => {
      finish(() => {
        reject(
          new McpDomainError('NETWORK', `SFTP subsystem timed out after ${String(timeoutMs)}ms.`)
        )
      })
    }, timeoutMs)
    const onError = (err: Error) => {
      finish(() => {
        reject(err)
      })
    }
    const onClose = () => {
      finish(() => {
        reject(new Error('SSH connection closed while opening SFTP subsystem'))
      })
    }
    client.once('error', onError)
    client.once('close', onClose)
    client.sftp((err, sftp) => {
      finish(() => {
        if (err) {
          reject(err)
          return
        }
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
    sftp.unlink(remotePath, () => {
      resolve()
    })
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
