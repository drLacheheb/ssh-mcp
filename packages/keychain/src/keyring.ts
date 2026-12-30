import { AsyncEntry, type EntryOptions } from '@napi-rs/keyring'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'

import type { ISecretStore, SecretLookup } from './types'

export { readLineFromTerminal, readSecretFromTerminal } from './prompt'

export interface KeyringEntryLike {
  getPassword(signal?: AbortSignal | null): Promise<string | null>
  setPassword(password: string, signal?: AbortSignal | null): Promise<void>
  deletePassword(signal?: AbortSignal | null): Promise<boolean>
}

export type KeyringEntryFactory = (
  service: string,
  account: string,
  options?: EntryOptions
) => KeyringEntryLike

export interface KeyringSecretStoreOptions {
  readonly timeoutMs?: number | undefined
  readonly entryOptions?: EntryOptions | undefined
  readonly entryFactory?: KeyringEntryFactory | undefined
}

const DEFAULT_TIMEOUT_MS = 5_000

function defaultEntryFactory(
  service: string,
  account: string,
  options?: EntryOptions
): KeyringEntryLike {
  return new AsyncEntry(service, account, options)
}

function wrapKeyringError(action: string, error: unknown): McpDomainError {
  const message = error instanceof Error ? error.message : String(error)
  return new McpDomainError(
    'AUTHENTICATION',
    `Failed to ${action} secret in OS keychain: ${message}`,
    'Ensure your OS keychain (Windows Credential Manager, macOS Keychain, or Linux Secret Service) is available and unlocked.'
  )
}

export class KeyringSecretStore implements ISecretStore {
  readonly #timeoutMs: number
  readonly #entryOptions: EntryOptions | undefined
  readonly #entryFactory: KeyringEntryFactory

  constructor(options: KeyringSecretStoreOptions = {}) {
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.#entryOptions = options.entryOptions
    this.#entryFactory = options.entryFactory ?? defaultEntryFactory
  }

  #entry(lookup: SecretLookup): KeyringEntryLike {
    return this.#entryFactory(lookup.service, lookup.account, this.#entryOptions)
  }

  async getSecret(lookup: SecretLookup): Promise<string | undefined> {
    try {
      const value = await this.#entry(lookup).getPassword(AbortSignal.timeout(this.#timeoutMs))
      return value !== null && value.length > 0 ? value : undefined
    } catch (error: unknown) {
      throw wrapKeyringError('read', error)
    }
  }

  async hasSecret(lookup: SecretLookup): Promise<boolean> {
    return (await this.getSecret(lookup)) !== undefined
  }

  async setSecret(lookup: SecretLookup, secret: string): Promise<void> {
    if (secret.length === 0) {
      throw new McpDomainError('VALIDATION', 'Secret value cannot be empty.')
    }
    try {
      await this.#entry(lookup).setPassword(secret, AbortSignal.timeout(this.#timeoutMs))
    } catch (error: unknown) {
      throw wrapKeyringError('store', error)
    }
  }

  async deleteSecret(lookup: SecretLookup): Promise<boolean> {
    try {
      return await this.#entry(lookup).deletePassword(AbortSignal.timeout(this.#timeoutMs))
    } catch (error: unknown) {
      throw wrapKeyringError('delete', error)
    }
  }
}
