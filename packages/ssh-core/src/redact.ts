const SECRET_PATTERNS: readonly RegExp[] = [
  /((?:password|pwd|passwd)\s*[=:]\s*)([^;\r\n'"&\s]+)/gi,
  /(Authorization\s*:\s*Bearer\s+)([^\r\n\s]+)/gi,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
]

export interface TruncateResult {
  readonly text: string
  readonly truncated: boolean
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function redactSecrets(text: string, literalSecrets: readonly string[] = []): string {
  let output = text
  for (const secret of literalSecrets) {
    if (secret.length >= 4) {
      output = output.replace(new RegExp(escapeRegExp(secret), 'g'), '[REDACTED]')
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (full, prefix: string | undefined) =>
      typeof prefix === 'string' && full.startsWith(prefix) ? `${prefix}[REDACTED]` : '[REDACTED]'
    )
  }
  return output
}

export function truncateOutput(text: string, maxBytes: number): TruncateResult {
  if (maxBytes <= 0) {
    return { text: '', truncated: text.length > 0 }
  }
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.byteLength <= maxBytes) {
    return { text, truncated: false }
  }
  let end = maxBytes
  while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1
  }
  const sliced = buffer.subarray(0, end).toString('utf8')
  const suffix = `\n...[truncated: ${String(buffer.byteLength)} bytes total, limit ${String(maxBytes)}; narrow output with head/tail/grep or Select-Object -First]`
  return { text: `${sliced}${suffix}`, truncated: true }
}
