import { buildStoreSecretHint, type SecretLookup } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'

import type { SshHostProfile, SshTargetOs } from './types'

export const DEFAULT_KEYCHAIN_SERVICE = 'ssh-mcp'
export const KEYCHAIN_HOSTS_ACCOUNT = 'hosts'

export function normalizeAlias(alias: string): string {
  return alias.trim().toLowerCase()
}

export function buildHostsLookup(service = DEFAULT_KEYCHAIN_SERVICE): SecretLookup {
  return {
    service,
    account: KEYCHAIN_HOSTS_ACCOUNT
  }
}

export function buildSecretLookup(profile: SshHostProfile): SecretLookup {
  return {
    service: profile.keychainService,
    account: `${profile.username}@${normalizeAlias(profile.alias)}`
  }
}

export function buildStorePasswordHint(profile: SshHostProfile, cliName?: string): string {
  const alias = normalizeAlias(profile.alias)
  const commandHint = cliName ? `${cliName} --set-password ${alias}` : undefined
  return buildStoreSecretHint(buildSecretLookup(profile), commandHint)
}

export function filterHostsByOs(
  hosts: readonly SshHostProfile[],
  os: SshTargetOs
): readonly SshHostProfile[] {
  return hosts.filter((entry) => entry.os === os)
}

export function resolveAllowedHost(
  hosts: readonly SshHostProfile[],
  requestedAlias: string
): SshHostProfile {
  const normalized = normalizeAlias(requestedAlias)
  const match = hosts.find((entry) => normalizeAlias(entry.alias) === normalized)
  if (!match) {
    const recovery =
      hosts.length === 0
        ? 'No hosts are configured yet. Ask the user to run ssh-mcp --add-host or configure SSH_HOSTS_FILE / SSH_HOSTS_JSON.'
        : `Retry with one of the configured host aliases: ${hosts
            .map((entry) => `${entry.alias} (${entry.os})`)
            .join(', ')}. Call ssh_list_hosts for details.`
    throw new McpDomainError(
      'FORBIDDEN',
      `Host "${requestedAlias}" is not in the configured SSH host allowlist.`,
      recovery
    )
  }
  return match
}
