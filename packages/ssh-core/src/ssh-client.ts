import { once } from 'node:events'

import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Client, ClientChannel } from 'ssh2'

import { redactSecrets, truncateOutput } from './redact'
import {
  createDefaultClient,
  type SshConnectionConfig,
  swallowError,
  withSshClient
} from './ssh-connection'
import type { ISshTransport, SshExecOptions, SshExecResult, SshHostProfile } from './types'

export { Ssh2FileTransfer, type Ssh2FileTransferOptions } from './sftp-client'

export interface Ssh2TransportOptions {
  readonly secrets: ISecretStore
  readonly cliName?: string | undefined
  readonly connectTimeoutMs?: number | undefined
  readonly defaultExecTimeoutMs?: number | undefined
  readonly defaultMaxOutputBytes?: number | undefined
  readonly clientFactory?: (() => Client) | undefined
}

interface RawExecOutcome {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

function buildStreamOutcome(
  closeArgs: unknown[],
  outChunks: readonly Buffer[],
  errChunks: readonly Buffer[]
): RawExecOutcome {
  const [code, signalName] = closeArgs
  const signalText =
    typeof signalName === 'string' && signalName.length > 0 ? signalName : undefined
  const rawErr = Buffer.concat(errChunks).toString('utf8')
  const pad = rawErr.length > 0 && !rawErr.endsWith('\n') ? '\n' : ''
  if (typeof code === 'number') {
    return { exitCode: code, stdout: Buffer.concat(outChunks).toString('utf8'), stderr: rawErr }
  }
  const exitCode = signalText ? 128 : 1
  const note = signalText
    ? `${pad}Process terminated by signal ${signalText}.\n`
    : `${pad}SSH channel closed without exit status.\n`
  return {
    exitCode,
    stdout: Buffer.concat(outChunks).toString('utf8'),
    stderr: `${rawErr}${note}`
  }
}

function collectStream(
  stream: ClientChannel,
  maxBytes: number,
  timeoutMs: number
): Promise<RawExecOutcome> {
  const outChunks: Buffer[] = []
  const errChunks: Buffer[] = []
  let outLen = 0
  let errLen = 0
  const cap = maxBytes + 1024

  stream.on('error', swallowError)
  stream.stderr.on('error', swallowError)
  stream.on('data', (chunk: Buffer) => {
    if (outLen < cap) {
      outChunks.push(chunk)
      outLen += chunk.byteLength
    }
  })
  stream.stderr.on('data', (chunk: Buffer) => {
    if (errLen < cap) {
      errChunks.push(chunk)
      errLen += chunk.byteLength
    }
  })

  const signal = AbortSignal.timeout(timeoutMs)
  return once(stream, 'close', { signal }).then(
    (closeArgs: unknown[]) => buildStreamOutcome(closeArgs, outChunks, errChunks),
    (err: unknown) => {
      stream.close()
      if (signal.aborted) {
        throw new McpDomainError('NETWORK', `SSH command timed out after ${String(timeoutMs)}ms.`)
      }
      throw err
    }
  )
}

function execOnClient(
  client: Client,
  options: SshExecOptions,
  limits: { readonly maxBytes: number; readonly timeoutMs: number }
): Promise<RawExecOutcome> {
  return new Promise((resolve, reject) => {
    const onClientError = (err: Error) => {
      reject(err)
    }
    const finish = () => {
      client.off('error', onClientError)
    }
    client.once('error', onClientError)
    client.exec(options.command, (err, stream) => {
      if (err) {
        finish()
        reject(err)
        return
      }
      const outcome = collectStream(stream, limits.maxBytes, limits.timeoutMs)
      if (options.stdin !== undefined) {
        stream.end(options.stdin, 'utf8')
      }
      outcome.then(
        (res) => {
          finish()
          resolve(res)
        },
        (execErr: unknown) => {
          finish()
          reject(execErr instanceof Error ? execErr : new Error(String(execErr)))
        }
      )
    })
  })
}

function formatExecResult(
  profile: SshHostProfile,
  raw: RawExecOutcome,
  meta: { readonly password: string; readonly maxBytes: number; readonly startedAt: number }
): SshExecResult {
  const normOut = raw.stdout.replaceAll('\r\n', '\n')
  const normErr = raw.stderr.replaceAll('\r\n', '\n')
  const cleanOut = truncateOutput(redactSecrets(normOut, [meta.password]), meta.maxBytes)
  const cleanErr = truncateOutput(redactSecrets(normErr, [meta.password]), meta.maxBytes)
  return {
    hostAlias: profile.alias,
    exitCode: raw.exitCode,
    stdout: cleanOut.text,
    stderr: cleanErr.text,
    durationMs: Date.now() - meta.startedAt,
    truncated: cleanOut.truncated || cleanErr.truncated
  }
}

export class Ssh2Transport implements ISshTransport {
  readonly #connection: SshConnectionConfig
  readonly #defaultExecTimeoutMs: number
  readonly #defaultMaxOutputBytes: number

  constructor(options: Ssh2TransportOptions) {
    this.#connection = {
      secrets: options.secrets,
      cliName: options.cliName,
      connectTimeoutMs: options.connectTimeoutMs ?? 15_000,
      clientFactory: options.clientFactory ?? createDefaultClient
    }
    this.#defaultExecTimeoutMs = options.defaultExecTimeoutMs ?? 30_000
    this.#defaultMaxOutputBytes = options.defaultMaxOutputBytes ?? 16 * 1024
  }

  testConnection(profile: SshHostProfile): Promise<{ readonly durationMs: number }> {
    return withSshClient(this.#connection, profile, ({ startedAt }) =>
      Promise.resolve({ durationMs: Date.now() - startedAt })
    )
  }

  exec(profile: SshHostProfile, options: SshExecOptions): Promise<SshExecResult> {
    const maxBytes = options.maxOutputBytes ?? this.#defaultMaxOutputBytes
    const timeoutMs = options.timeoutMs ?? this.#defaultExecTimeoutMs
    return withSshClient(this.#connection, profile, async ({ client, password, startedAt }) => {
      const raw = await execOnClient(client, options, { maxBytes, timeoutMs })
      return formatExecResult(profile, raw, { password, maxBytes, startedAt })
    })
  }
}
