import type { SecretLookup } from './types'

export type { ISecretStore, SecretLookup } from './types'

export function buildStoreSecretHint(lookup: SecretLookup, commandHint?: string): string {
  if (commandHint) {
    return `Store the secret in your OS keychain (service "${lookup.service}", account "${lookup.account}") by running: ${commandHint}`
  }
  return `Store the secret in your OS keychain under service "${lookup.service}" and account "${lookup.account}".`
}
