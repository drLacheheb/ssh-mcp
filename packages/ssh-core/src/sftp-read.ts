import { StringDecoder } from 'node:string_decoder'

import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { SFTPWrapper } from 'ssh2'

import { redactSecrets } from './redact'
import { statRemote } from './sftp-io'
import {
  detectTextEncoding,
  type LineRangeSnapshot,
  RangeLineCollector,
  sliceTailText
} from './sftp-text'
import { swallowError } from './ssh-connection'
import type { SftpReadFileResult, SshHostProfile } from './types'

export interface ReadFileSession {
  readonly profile: SshHostProfile
  readonly remotePath: string
  readonly fromLine: number
  readonly lines: number
  readonly tail: boolean
  readonly maxOutputBytes: number
  readonly maxScanBytes: number
  readonly timeoutMs: number
  readonly password: string
  readonly startedAt: number
}

const MIN_TAIL_WINDOW_BYTES = 256 * 1024

type DestroyableStream = NodeJS.ReadableStream & { destroy: () => void }

function detachStream(
  stream: DestroyableStream,
  handlers: {
    readonly onData: (raw: Buffer | string) => void
    readonly onEnd: () => void
    readonly onError: (err: Error) => void
  }
): void {
  stream.off('data', handlers.onData)
  stream.off('end', handlers.onEnd)
  stream.off('error', handlers.onError)
  stream.on('error', swallowError)
}

function makeChunkHandler(
  stream: DestroyableStream,
  onChunk: (chunk: Buffer) => boolean,
  finish: (outcome?: Error) => void
): (raw: Buffer | string) => void {
  return (raw: Buffer | string) => {
    try {
      if (onChunk(Buffer.isBuffer(raw) ? raw : Buffer.from(raw))) {
        stream.destroy()
        finish()
      }
    } catch (error: unknown) {
      stream.destroy()
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  }
}

function readStreamChunks(
  stream: DestroyableStream,
  timeoutMs: number,
  onChunk: (chunk: Buffer) => boolean
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const onEnd = () => {
      finish()
    }
    const onError = (err: Error) => {
      finish(err)
    }
    const onData = makeChunkHandler(stream, onChunk, (err) => {
      finish(err)
    })
    const timer = setTimeout(() => {
      stream.destroy()
      finish(new McpDomainError('NETWORK', `SFTP read timed out after ${String(timeoutMs)}ms.`))
    }, timeoutMs)
    const finish = (outcome?: Error) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      detachStream(stream, { onData, onEnd, onError })
      if (outcome) {
        reject(outcome)
        return
      }
      resolve()
    }
    stream.on('data', onData)
    stream.once('end', onEnd)
    stream.once('error', onError)
  })
}

async function readTailSnapshot(
  sftp: SFTPWrapper,
  ctx: ReadFileSession,
  totalBytes: number
): Promise<LineRangeSnapshot> {
  const windowBytes = Math.min(totalBytes, Math.max(ctx.maxOutputBytes * 4, MIN_TAIL_WINDOW_BYTES))
  const start = Math.max(0, totalBytes - windowBytes)
  let decoder: StringDecoder | undefined
  let decoded = ''

  await readStreamChunks(
    sftp.createReadStream(ctx.remotePath, { start, end: totalBytes - 1 }),
    ctx.timeoutMs,
    (chunk) => {
      if (!decoder) {
        const header = detectTextEncoding(chunk, start === 0, ctx.remotePath)
        decoder = new StringDecoder(header.encoding)
        decoded += decoder.write(header.payload)
      } else {
        decoded += decoder.write(chunk)
      }
      return false
    }
  )
  if (decoder) {
    decoded += decoder.end()
  }
  return sliceTailText(decoded, {
    maxLines: ctx.lines,
    partialStart: start > 0,
    maxBytes: ctx.maxOutputBytes
  })
}

async function readRangeSnapshot(
  sftp: SFTPWrapper,
  ctx: ReadFileSession
): Promise<LineRangeSnapshot> {
  const collector = new RangeLineCollector(ctx.fromLine, ctx.lines, ctx.maxOutputBytes)
  let decoder: StringDecoder | undefined
  let scannedBytes = 0

  await readStreamChunks(sftp.createReadStream(ctx.remotePath), ctx.timeoutMs, (chunk) => {
    scannedBytes += chunk.byteLength
    if (scannedBytes > ctx.maxScanBytes && collector.currentLine < ctx.fromLine) {
      throw new McpDomainError(
        'VALIDATION',
        `Reached the ${String(ctx.maxScanBytes)}-byte scan limit at line ${String(collector.currentLine)} before line ${String(ctx.fromLine)} in "${ctx.remotePath}".`,
        'Use tail=true for the end of large files, choose a smaller fromLine, or use ssh_download_file.'
      )
    }
    if (!decoder) {
      const header = detectTextEncoding(chunk, true, ctx.remotePath)
      decoder = new StringDecoder(header.encoding)
      collector.push(decoder.write(header.payload))
    } else {
      collector.push(decoder.write(chunk))
    }
    return collector.isDone()
  })

  if (decoder && !collector.isDone()) {
    collector.push(decoder.end())
  }
  return collector.finish()
}

async function readFileSnapshot(
  sftp: SFTPWrapper,
  ctx: ReadFileSession,
  totalBytes: number
): Promise<LineRangeSnapshot> {
  if (totalBytes === 0) {
    return { linesReturned: 0, hasMore: false, truncated: false, content: '' }
  }
  if (ctx.tail) {
    return readTailSnapshot(sftp, ctx, totalBytes)
  }
  return readRangeSnapshot(sftp, ctx)
}

export async function performReadFile(
  sftp: SFTPWrapper,
  ctx: ReadFileSession
): Promise<SftpReadFileResult> {
  const remoteStats = await statRemote(sftp, ctx.remotePath)
  if (!remoteStats) {
    throw new McpDomainError(
      'NOT_FOUND',
      `Remote file "${ctx.remotePath}" not found on ${ctx.profile.alias}.`
    )
  }
  if (!remoteStats.isFile()) {
    throw new McpDomainError('VALIDATION', `Remote path "${ctx.remotePath}" is not a regular file.`)
  }
  const snapshot = await readFileSnapshot(sftp, ctx, remoteStats.size)

  return {
    hostAlias: ctx.profile.alias,
    remotePath: ctx.remotePath,
    mode: ctx.tail ? 'tail' : 'range',
    ...(snapshot.fromLine !== undefined ? { fromLine: snapshot.fromLine } : {}),
    ...(snapshot.toLine !== undefined ? { toLine: snapshot.toLine } : {}),
    linesReturned: snapshot.linesReturned,
    totalBytes: remoteStats.size,
    hasMore: snapshot.hasMore,
    truncated: snapshot.truncated,
    content: redactSecrets(snapshot.content, [ctx.password]),
    durationMs: Date.now() - ctx.startedAt
  }
}
