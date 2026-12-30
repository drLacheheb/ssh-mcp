import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import { detectTextEncoding, RangeLineCollector, sliceTailText } from '../../src/sftp-text'

describe('sftp-text helpers', () => {
  it('detects UTF-8 BOM, UTF-16LE BOM, and rejects binary files', () => {
    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello')])
    const utf8 = detectTextEncoding(utf8Bom, true, '/tmp/a.txt')
    expect(utf8.encoding).toBe('utf8')
    expect(utf8.payload.toString('utf8')).toBe('hello')

    const utf16Bom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi', 'utf16le')])
    const utf16 = detectTextEncoding(utf16Bom, true, '/C:/Logs/ERRORLOG')
    expect(utf16.encoding).toBe('utf16le')
    expect(utf16.payload.toString('utf16le')).toBe('hi')

    const binary = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x02])
    expect(() => detectTextEncoding(binary, true, '/usr/bin/ls')).toThrow(McpDomainError)
  })

  it('collects line ranges across chunk boundaries, handles CRLF splits, and tracks hasMore', () => {
    const c1 = new RangeLineCollector(2, 2, 1024)
    c1.push('line1\r')
    c1.push('\nline2\r\nline3\nline4\n')
    expect(c1.isDone()).toBe(true)
    expect(c1.finish()).toEqual({
      fromLine: 2,
      toLine: 3,
      linesReturned: 2,
      hasMore: true,
      truncated: false,
      content: 'line2\nline3'
    })

    const c2 = new RangeLineCollector(1, 2, 1024)
    c2.push('only1\nonly2\n')
    expect(c2.isDone()).toBe(false)
    expect(c2.finish()).toEqual({
      fromLine: 1,
      toLine: 2,
      linesReturned: 2,
      hasMore: false,
      truncated: false,
      content: 'only1\nonly2'
    })

    const pastEof = new RangeLineCollector(10, 5, 1024)
    pastEof.push('one\ntwo\n')
    expect(pastEof.finish()).toEqual({
      linesReturned: 0,
      hasMore: false,
      truncated: false,
      content: ''
    })
  })

  it('caps RangeLineCollector output without skipping paginated lines or injecting shell hints', () => {
    const multi = new RangeLineCollector(1, 10, 15)
    multi.push('1111111111\n2222222222\n3333333333\n')
    expect(multi.isDone()).toBe(true)
    expect(multi.finish()).toEqual({
      fromLine: 1,
      toLine: 1,
      linesReturned: 1,
      hasMore: true,
      truncated: true,
      content: '1111111111'
    })

    const nextPage = new RangeLineCollector(2, 10, 15)
    nextPage.push('1111111111\n2222222222\n3333333333\n')
    expect(nextPage.finish()).toMatchObject({
      fromLine: 2,
      toLine: 2,
      linesReturned: 1,
      content: '2222222222'
    })

    const singleOversized = new RangeLineCollector(1, 10, 10)
    singleOversized.push('first-line-1234567890\nsecond-line\n')
    expect(singleOversized.finish()).toEqual({
      fromLine: 1,
      toLine: 1,
      linesReturned: 1,
      hasMore: true,
      truncated: true,
      content: 'first-line'
    })
  })

  it('slices tail lines with exact line numbers for full reads and trailing byte caps for large reads', () => {
    const full = sliceTailText('a\r\nb\r\nc\r\nd\r\n', {
      maxLines: 2,
      partialStart: false,
      maxBytes: 1024
    })
    expect(full).toEqual({
      fromLine: 3,
      toLine: 4,
      linesReturned: 2,
      hasMore: false,
      truncated: false,
      content: 'c\nd'
    })

    const windowed = sliceTailText('cut-off\nl1\nl2\nl3\n', {
      maxLines: 2,
      partialStart: true,
      maxBytes: 1024
    })
    expect(windowed).toEqual({
      linesReturned: 2,
      hasMore: false,
      truncated: false,
      content: 'l2\nl3'
    })

    const singleHuge = sliceTailText('abcdefghij0123456789', {
      maxLines: 5,
      partialStart: true,
      maxBytes: 6
    })
    expect(singleHuge).toEqual({
      linesReturned: 1,
      hasMore: false,
      truncated: true,
      content: '456789'
    })
  })
})
