import { StringDecoder } from 'node:string_decoder'

import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { SFTPWrapper } from 'ssh2'

import { redactSecrets } from './redact'
import { statRemote } from './sftp-io'
import {
  detectTextEncoding,
  isUtf16LeBom,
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
const BOM_BUFFER_BYTES = 3

type DestroyableStream = NodeJS.ReadableStream & { destroy: () => void }

interface StreamHandlers {
  readonly onData: (raw: Buffer | string) => void
  readonly onEnd: () => void
  readonly onError: (err: Error) => void
  readonly onClose: () => void
}

function detachStream(stream: DestroyableStream, handlers: StreamHandlers): void {
  stream.off('data', handlers.onData)
  stream.off('end', handlers.onEnd)
  stream.off('error', handlers.onError)
  stream.off('close', handlers.onClose)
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
        finish()
        stream.destroy()
      }
    } catch (error: unknown) {
      finish(error instanceof Error ? error : new Error(String(error)))
      stream.destroy()
    }
  }
}

function attachStreamHandlers(stream: DestroyableStream, handlers: StreamHandlers): void {
  stream.on('data', handlers.onData)
  stream.once('end', handlers.onEnd)
  stream.once('error', handlers.onError)
  stream.once('close', handlers.onClose)
}

function createStreamHandlers(
  stream: DestroyableStream,
  onChunk: (chunk: Buffer) => boolean,
  finish: (outcome?: Error) => void
): StreamHandlers {
  return {
    onData: makeChunkHandler(stream, onChunk, finish),
    onEnd: () => {
      finish()
    },
    onError: (err: Error) => {
      finish(err)
    },
    onClose: () => {
      finish(new McpDomainError('NETWORK', 'SFTP read stream closed unexpectedly.'))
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
    const finish = (outcome?: Error) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      detachStream(stream, handlers)
      if (outcome) {
        reject(outcome)
        return
      }
      resolve()
    }
    const handlers = createStreamHandlers(stream, onChunk, finish)
    const timer = setTimeout(() => {
      finish(new McpDomainError('NETWORK', `SFTP read timed out after ${String(timeoutMs)}ms.`))
      stream.destroy()
    }, timeoutMs)
    attachStreamHandlers(stream, handlers)
  })
}

class ChunkTextDecoder {
  readonly #atFileStart: boolean
  readonly #remotePath: string
  #decoder: StringDecoder | undefined
  #pending: Buffer[] = []
  #pendingBytes = 0

  constructor(options: {
    readonly atFileStart: boolean
    readonly remotePath: string
    readonly forcedEncoding?: 'utf16le' | undefined
  }) {
    this.#atFileStart = options.atFileStart
    this.#remotePath = options.remotePath
    if (options.forcedEncoding) {
      this.#decoder = new StringDecoder(options.forcedEncoding)
    }
  }

  write(chunk: Buffer): string {
    if (this.#decoder) {
      return this.#decoder.write(chunk)
    }
    this.#pending.push(chunk)
    this.#pendingBytes += chunk.byteLength
    if (this.#pendingBytes < BOM_BUFFER_BYTES) {
      return ''
    }
    return this.#initDecoder()
  }

  end(): string {
    let text = ''
    if (!this.#decoder && this.#pendingBytes > 0) {
      text += this.#initDecoder()
    }
    if (this.#decoder) {
      text += this.#decoder.end()
    }
    return text
  }

  #initDecoder(): string {
    const combined = Buffer.concat(this.#pending)
    this.#pending = []
    this.#pendingBytes = 0
    const header = detectTextEncoding(combined, this.#atFileStart, this.#remotePath)
    this.#decoder = new StringDecoder(header.encoding)
    return this.#decoder.write(header.payload)
  }
}

async function peekFileHeader(
  sftp: SFTPWrapper,
  remotePath: string,
  timeoutMs: number
): Promise<Buffer> {
  const chunks: Buffer[] = []
  await readStreamChunks(
    sftp.createReadStream(remotePath, { start: 0, end: 1 }),
    timeoutMs,
    (c) => {
      chunks.push(c)
      return false
    }
  )
  return Buffer.concat(chunks)
}

async function readTailSnapshot(
  sftp: SFTPWrapper,
  ctx: ReadFileSession,
  totalBytes: number
): Promise<LineRangeSnapshot> {
  const windowBytes = Math.min(totalBytes, Math.max(ctx.maxOutputBytes * 4, MIN_TAIL_WINDOW_BYTES))
  const rawStart = Math.max(0, totalBytes - windowBytes)
  const isUtf16Le =
    rawStart > 0 && isUtf16LeBom(await peekFileHeader(sftp, ctx.remotePath, ctx.timeoutMs))
  const start = isUtf16Le && rawStart % 2 !== 0 ? Math.min(rawStart + 1, totalBytes - 1) : rawStart
  const decoder = new ChunkTextDecoder({
    atFileStart: start === 0,
    remotePath: ctx.remotePath,
    ...(isUtf16Le ? { forcedEncoding: 'utf16le' as const } : {})
  })
  let decoded = ''

  await readStreamChunks(
    sftp.createReadStream(ctx.remotePath, { start, end: totalBytes - 1 }),
    ctx.timeoutMs,
    (chunk) => {
      decoded += decoder.write(chunk)
      return false
    }
  )
  decoded += decoder.end()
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
  const decoder = new ChunkTextDecoder({ atFileStart: true, remotePath: ctx.remotePath })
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
    collector.push(decoder.write(chunk))
    return collector.isDone()
  })

  if (!collector.isDone()) {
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
