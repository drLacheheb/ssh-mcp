import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'

export type DetectedTextEncoding = 'utf8' | 'utf16le'

export interface DetectedChunkHeader {
  readonly encoding: DetectedTextEncoding
  readonly payload: Buffer
}

export interface LineRangeSnapshot {
  readonly fromLine?: number | undefined
  readonly toLine?: number | undefined
  readonly linesReturned: number
  readonly hasMore: boolean
  readonly truncated: boolean
  readonly content: string
}

const BINARY_PROBE_BYTES = 8 * 1024

function hasPrefix(chunk: Buffer, prefix: readonly number[]): boolean {
  return chunk.byteLength >= prefix.length && prefix.every((byte, idx) => chunk[idx] === byte)
}

export function isUtf16LeBom(chunk: Buffer): boolean {
  return hasPrefix(chunk, [0xff, 0xfe])
}

export function detectTextEncoding(
  firstChunk: Buffer,
  atFileStart: boolean,
  remotePath: string
): DetectedChunkHeader {
  if (atFileStart && isUtf16LeBom(firstChunk)) {
    return { encoding: 'utf16le', payload: firstChunk.subarray(2) }
  }
  const hasUtf8Bom = atFileStart && hasPrefix(firstChunk, [0xef, 0xbb, 0xbf])
  const payload = hasUtf8Bom ? firstChunk.subarray(3) : firstChunk
  const probe = payload.subarray(0, Math.min(payload.byteLength, BINARY_PROBE_BYTES))
  if (probe.includes(0)) {
    throw new McpDomainError(
      'VALIDATION',
      `Remote file "${remotePath}" appears to be binary.`,
      'Use ssh_download_file to fetch binary files instead of ssh_read_file.'
    )
  }
  return { encoding: 'utf8', payload }
}

function splitNormalizedLines(text: string): readonly string[] {
  const normalized = text.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  if (normalized.length === 0) {
    return []
  }
  const lines = normalized.split('\n')
  if (lines.at(-1) === '') {
    lines.pop()
  }
  return lines
}

function truncateHeadUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return ''
  }
  const buf = Buffer.from(text, 'utf8')
  if (buf.byteLength <= maxBytes) {
    return text
  }
  let end = maxBytes
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString('utf8')
}

function truncateTailUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return ''
  }
  const buf = Buffer.from(text, 'utf8')
  if (buf.byteLength <= maxBytes) {
    return text
  }
  let start = buf.byteLength - maxBytes
  while (start < buf.byteLength && ((buf[start] ?? 0) & 0xc0) === 0x80) {
    start += 1
  }
  return buf.subarray(start).toString('utf8')
}

function takeTrailingLinesWithinBytes(
  lines: readonly string[],
  maxBytes: number
): { readonly kept: readonly string[]; readonly truncated: boolean } {
  const full = lines.join('\n')
  if (Buffer.byteLength(full, 'utf8') <= maxBytes) {
    return { kept: lines, truncated: false }
  }
  const kept: string[] = []
  let usedBytes = 0
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? ''
    const extra = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0)
    if (usedBytes + extra > maxBytes) {
      if (kept.length === 0) {
        kept.push(truncateTailUtf8(line, maxBytes))
      }
      break
    }
    kept.push(line)
    usedBytes += extra
  }
  kept.reverse()
  return { kept, truncated: true }
}

function stripPartialLeadingLine(
  rawText: string,
  partialStart: boolean
): { readonly text: string; readonly droppedPartialLine: boolean } {
  const normalized = rawText.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  if (!partialStart) {
    return { text: normalized, droppedPartialLine: false }
  }
  const firstBreak = normalized.indexOf('\n')
  if (firstBreak !== -1) {
    return { text: normalized.slice(firstBreak + 1), droppedPartialLine: false }
  }
  return { text: normalized, droppedPartialLine: normalized.length > 0 }
}

export function sliceTailText(
  rawText: string,
  options: {
    readonly maxLines: number
    readonly partialStart: boolean
    readonly maxBytes: number
  }
): LineRangeSnapshot {
  const { text, droppedPartialLine } = stripPartialLeadingLine(rawText, options.partialStart)
  const allLines = splitNormalizedLines(text)
  if (allLines.length === 0) {
    return { linesReturned: 0, hasMore: false, truncated: false, content: '' }
  }
  const selected = allLines.slice(-options.maxLines)
  const { kept, truncated } = takeTrailingLinesWithinBytes(selected, options.maxBytes)
  const lineBounds = options.partialStart
    ? {}
    : { fromLine: allLines.length - kept.length + 1, toLine: allLines.length }
  return {
    ...lineBounds,
    linesReturned: kept.length,
    hasMore: false,
    truncated: truncated || droppedPartialLine,
    content: kept.join('\n')
  }
}

export class RangeLineCollector {
  readonly #fromLine: number
  readonly #maxLines: number
  readonly #maxBytes: number
  readonly #lines: string[] = []
  #currentLine = 1
  #partial = ''
  #pendingCr = false
  #capturedBytes = 0
  #hasMore = false
  #truncated = false

  constructor(fromLine: number, maxLines: number, maxBytes: number) {
    this.#fromLine = fromLine
    this.#maxLines = maxLines
    this.#maxBytes = maxBytes
  }

  get currentLine(): number {
    return this.#currentLine
  }

  isDone(): boolean {
    return this.#truncated || (this.#lines.length >= this.#maxLines && this.#hasMore)
  }

  push(chunkText: string): void {
    if (chunkText.length === 0 || this.isDone()) {
      return
    }
    const normalized = this.#normalizeChunk(chunkText)
    let start = 0
    while (start < normalized.length && !this.isDone()) {
      if (this.#lines.length >= this.#maxLines) {
        this.#hasMore = true
        return
      }
      const nl = normalized.indexOf('\n', start)
      if (nl === -1) {
        this.#appendFragment(normalized.slice(start))
        return
      }
      this.#appendFragment(normalized.slice(start, nl))
      this.#commitLine()
      start = nl + 1
    }
  }

  finish(): LineRangeSnapshot {
    if (!this.#truncated && this.#partial.length > 0) {
      if (this.#lines.length >= this.#maxLines) {
        this.#hasMore = true
      } else {
        this.#commitLine()
      }
    }
    if (this.#lines.length === 0) {
      return {
        linesReturned: 0,
        hasMore: this.#hasMore,
        truncated: this.#truncated,
        content: ''
      }
    }
    return {
      fromLine: this.#fromLine,
      toLine: this.#fromLine + this.#lines.length - 1,
      linesReturned: this.#lines.length,
      hasMore: this.#hasMore,
      truncated: this.#truncated,
      content: this.#lines.join('\n')
    }
  }

  #normalizeChunk(raw: string): string {
    let text = raw
    if (this.#pendingCr) {
      this.#pendingCr = false
      if (text.startsWith('\n')) {
        text = text.slice(1)
      }
    }
    text = text.replaceAll('\r\n', '\n')
    if (text.endsWith('\r')) {
      this.#pendingCr = true
      text = `${text.slice(0, -1)}\n`
    }
    return text.replaceAll('\r', '\n')
  }

  #appendFragment(fragment: string): void {
    if (this.#currentLine < this.#fromLine) {
      return
    }
    this.#partial += fragment
    const pendingBytes =
      this.#capturedBytes +
      (this.#lines.length > 0 ? 1 : 0) +
      Buffer.byteLength(this.#partial, 'utf8')
    if (pendingBytes > this.#maxBytes) {
      if (this.#lines.length === 0) {
        this.#lines.push(truncateHeadUtf8(this.#partial, this.#maxBytes))
      }
      this.#partial = ''
      this.#truncated = true
      this.#hasMore = true
    }
  }

  #commitLine(): void {
    if (this.#currentLine >= this.#fromLine && !this.#truncated) {
      const separator = this.#lines.length > 0 ? 1 : 0
      this.#lines.push(this.#partial)
      this.#capturedBytes += separator + Buffer.byteLength(this.#partial, 'utf8')
    }
    this.#partial = ''
    this.#currentLine += 1
  }
}
