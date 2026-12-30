import { once } from 'node:events'

import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { Client, type ClientChannel } from 'ssh2'

import { buildSecretLookup, buildStorePasswordHint } from './host-registry'
import { redactSecrets, truncateOutput } from './redact'
import type { ISshTransport, SshExecOptions, SshExecResult, SshHostProfile } from './types'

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

function swallowError(): void {
  // Handled by active once/exec promise listeners; prevents uncaught EventEmitter crashes.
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

function mapSshError(error: unknown, profile: SshHostProfile, cliName?: string): McpDomainError {
  if (error instanceof McpDomainError) {
    return error
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/authentication|all configured authentication methods failed/i.test(message)) {
    return new McpDomainError(
      'AUTHENTICATION',
      `SSH authentication failed for ${profile.username}@${profile.host}.`,
      `Verify the stored keychain password. ${buildStorePasswordHint(profile, cliName)}`
    )
  }
  return new McpDomainError(
    'NETWORK',
    `SSH error on ${profile.alias} (${profile.host}:${String(profile.port)}): ${message}`
  )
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

function waitForReady(client: Client, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out after ${String(timeoutMs)}ms waiting for SSH handshake`))
    }, timeoutMs + 5_000)
    const onReady = () => {
      cleanup()
      resolve()
    }
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    const onClose = () => {
      cleanup()
      reject(new Error('SSH connection closed before handshake completed'))
    }
    const cleanup = () => {
      clearTimeout(timer)
      client.off('ready', onReady)
      client.off('error', onError)
      client.off('close', onClose)
    }
    client.once('ready', onReady)
    client.once('error', onError)
    client.once('close', onClose)
  })
}

export class Ssh2Transport implements ISshTransport {
  readonly #secrets: ISecretStore
  readonly #cliName: string | undefined
  readonly #connectTimeoutMs: number
  readonly #defaultExecTimeoutMs: number
  readonly #defaultMaxOutputBytes: number
  readonly #clientFactory: () => Client

  constructor(options: Ssh2TransportOptions) {
    this.#secrets = options.secrets
    this.#cliName = options.cliName
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 15_000
    this.#defaultExecTimeoutMs = options.defaultExecTimeoutMs ?? 30_000
    this.#defaultMaxOutputBytes = options.defaultMaxOutputBytes ?? 16 * 1024
    this.#clientFactory = options.clientFactory ?? (() => new Client())
  }

  async #requirePassword(profile: SshHostProfile): Promise<string> {
    const password = await this.#secrets.getSecret(buildSecretLookup(profile))
    if (!password) {
      throw new McpDomainError(
        'AUTHENTICATION',
        `No SSH password found in OS keychain for host "${profile.alias}" (user "${profile.username}").`,
        buildStorePasswordHint(profile, this.#cliName)
      )
    }
    return password
  }

  async testConnection(profile: SshHostProfile): Promise<{ readonly durationMs: number }> {
    const password = await this.#requirePassword(profile)
    const startedAt = Date.now()
    const client = this.#clientFactory()
    client.on('error', swallowError)
    try {
      const ready = waitForReady(client, this.#connectTimeoutMs)
      client.connect({
        host: profile.host,
        port: profile.port,
        username: profile.username,
        password,
        readyTimeout: this.#connectTimeoutMs
      })
      await ready
      return { durationMs: Date.now() - startedAt }
    } catch (error: unknown) {
      client.destroy()
      throw mapSshError(error, profile, this.#cliName)
    } finally {
      client.end()
    }
  }

  async exec(profile: SshHostProfile, options: SshExecOptions): Promise<SshExecResult> {
    const password = await this.#requirePassword(profile)
    const startedAt = Date.now()
    const client = this.#clientFactory()
    client.on('error', swallowError)
    const maxBytes = options.maxOutputBytes ?? this.#defaultMaxOutputBytes
    const timeoutMs = options.timeoutMs ?? this.#defaultExecTimeoutMs

    try {
      const ready = waitForReady(client, this.#connectTimeoutMs)
      client.connect({
        host: profile.host,
        port: profile.port,
        username: profile.username,
        password,
        readyTimeout: this.#connectTimeoutMs
      })
      await ready

      const raw = await execOnClient(client, options, { maxBytes, timeoutMs })
      return formatExecResult(profile, raw, { password, maxBytes, startedAt })
    } catch (error: unknown) {
      client.destroy()
      throw mapSshError(error, profile, this.#cliName)
    } finally {
      client.end()
    }
  }
}
