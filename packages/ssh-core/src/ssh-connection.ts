import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { Client } from 'ssh2'

import { buildSecretLookup, buildStorePasswordHint } from './host-registry'
import type { SshHostProfile } from './types'

export interface SshConnectionConfig {
  readonly secrets: ISecretStore
  readonly cliName?: string | undefined
  readonly connectTimeoutMs: number
  readonly clientFactory: () => Client
}

export function swallowError(): void {
  // Handled by active promise listeners; prevents uncaught EventEmitter crashes.
}

export function mapSshError(
  error: unknown,
  profile: SshHostProfile,
  cliName?: string
): McpDomainError {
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

export async function requireKeychainPassword(
  secrets: ISecretStore,
  profile: SshHostProfile,
  cliName?: string
): Promise<string> {
  const password = await secrets.getSecret(buildSecretLookup(profile))
  if (!password) {
    throw new McpDomainError(
      'AUTHENTICATION',
      `No SSH password found in OS keychain for host "${profile.alias}" (user "${profile.username}").`,
      buildStorePasswordHint(profile, cliName)
    )
  }
  return password
}

export function waitForReady(client: Client, timeoutMs: number): Promise<void> {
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

export async function withSshClient<T>(
  config: SshConnectionConfig,
  profile: SshHostProfile,
  action: (session: {
    readonly client: Client
    readonly password: string
    readonly startedAt: number
  }) => Promise<T>
): Promise<T> {
  const password = await requireKeychainPassword(config.secrets, profile, config.cliName)
  const startedAt = Date.now()
  const client = config.clientFactory()
  client.on('error', swallowError)
  try {
    const ready = waitForReady(client, config.connectTimeoutMs)
    client.connect({
      host: profile.host,
      port: profile.port,
      username: profile.username,
      password,
      readyTimeout: config.connectTimeoutMs
    })
    await ready
    return await action({ client, password, startedAt })
  } catch (error: unknown) {
    client.destroy()
    throw mapSshError(error, profile, config.cliName)
  } finally {
    client.end()
  }
}

export function createDefaultClient(): Client {
  return new Client()
}
