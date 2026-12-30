import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { describe, expect, it } from 'vitest'

import { buildStoreSecretHint, type SecretLookup } from '../../src'
import { type KeyringEntryLike, KeyringSecretStore } from '../../src/keyring'
import { applySecretInput } from '../../src/prompt'

const LOOKUP: SecretLookup = {
  service: 'ssh-mcp',
  account: 'ops@app-01'
}

function createMemoryStore() {
  const entries = new Map<string, string>()
  const store = new KeyringSecretStore({
    entryFactory: (service, account): KeyringEntryLike => {
      const key = `${service}:${account}`
      return {
        getPassword: () => Promise.resolve(entries.get(key) ?? null),
        setPassword: (password) => {
          entries.set(key, password)
          return Promise.resolve()
        },
        deletePassword: () => Promise.resolve(entries.delete(key))
      }
    }
  })
  return { store, entries }
}

describe('KeyringSecretStore', () => {
  it('stores, reads, checks, and deletes secrets by service and account', async () => {
    const { store } = createMemoryStore()

    await expect(store.getSecret(LOOKUP)).resolves.toBeUndefined()
    await expect(store.hasSecret(LOOKUP)).resolves.toBe(false)

    await store.setSecret(LOOKUP, 'demo-pass')
    await expect(store.getSecret(LOOKUP)).resolves.toBe('demo-pass')
    await expect(store.hasSecret(LOOKUP)).resolves.toBe(true)

    await expect(store.deleteSecret(LOOKUP)).resolves.toBe(true)
    await expect(store.deleteSecret(LOOKUP)).resolves.toBe(false)
    await expect(store.getSecret(LOOKUP)).resolves.toBeUndefined()
  })

  it('rejects empty secrets with a VALIDATION error', async () => {
    const { store } = createMemoryStore()
    await expect(store.setSecret(LOOKUP, '')).rejects.toThrow(McpDomainError)
  })

  it('wraps backend keyring failures in an AUTHENTICATION McpDomainError', async () => {
    const failing = new KeyringSecretStore({
      entryFactory: (): KeyringEntryLike => ({
        getPassword: () => Promise.reject(new Error('keyring locked')),
        setPassword: () => Promise.reject(new Error('keyring locked')),
        deletePassword: () => Promise.reject(new Error('keyring locked'))
      })
    })

    await expect(failing.getSecret(LOOKUP)).rejects.toThrow(McpDomainError)
    await expect(failing.setSecret(LOOKUP, 'demo')).rejects.toThrow(McpDomainError)
    await expect(failing.deleteSecret(LOOKUP)).rejects.toThrow(McpDomainError)
  })

  it('formats cross-platform store hints with or without a CLI command', () => {
    expect(buildStoreSecretHint(LOOKUP)).toContain('service "ssh-mcp" and account "ops@app-01"')
    expect(buildStoreSecretHint(LOOKUP, 'ssh-mcp --set-password app-01')).toContain(
      'ssh-mcp --set-password app-01'
    )
  })

  it('handles typing, backspace, and ignores ANSI escape sequences in secret prompt input', () => {
    let value = ''
    value = applySecretInput(value, 'abc')
    value = applySecretInput(value, '\u001b[A')
    value = applySecretInput(value, '\u007f')
    value = applySecretInput(value, 'd\be')
    expect(value).toBe('abe')
  })
})
