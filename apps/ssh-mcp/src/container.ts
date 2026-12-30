import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { SshBashRunner } from '@ssh-mcp/bash-core/ssh'
import type { ISecretStore } from '@ssh-mcp/keychain'
import { KeyringSecretStore } from '@ssh-mcp/keychain/keyring'
import { readPackageVersion } from '@ssh-mcp/mcp-kit/version'
import { SshPowerShellRunner } from '@ssh-mcp/powershell-core/ssh'
import { buildSecretLookup, type SshHostProfile } from '@ssh-mcp/ssh-core'
import { resolveRuntimeHosts, type SshRuntimeConfig } from '@ssh-mcp/ssh-core/config'
import { Ssh2Transport } from '@ssh-mcp/ssh-core/ssh'

import { createSshUseCases, type ISshShellGateway } from './application/use-cases'
import { createSshMcpServer } from './presentation/mcp-server'

export interface SshContainerOverrides {
  readonly gateway?: ISshShellGateway | undefined
  readonly getHosts?: (() => Promise<readonly SshHostProfile[]>) | undefined
}

function buildDefaultGateway(config: SshRuntimeConfig, secrets: ISecretStore): ISshShellGateway {
  const transport = new Ssh2Transport({
    secrets,
    cliName: 'ssh-mcp',
    connectTimeoutMs: config.connectTimeoutMs,
    defaultMaxOutputBytes: config.maxOutputBytes
  })
  const powershell = new SshPowerShellRunner({
    transport,
    secrets,
    maxOutputBytes: config.maxOutputBytes
  })
  const bash = new SshBashRunner({
    transport,
    secrets,
    maxOutputBytes: config.maxOutputBytes,
    cliName: 'ssh-mcp'
  })

  return {
    executePowerShell: (profile, script, timeoutMs) =>
      powershell.executeScript(profile, script, timeoutMs),
    executeBash: (profile, script, options) => bash.executeScript(profile, script, options),
    hasKeychainPassword: (profile) => secrets.hasSecret(buildSecretLookup(profile))
  }
}

export function buildSshMcpServer(
  config: SshRuntimeConfig,
  overrides: SshContainerOverrides = {}
): McpServer {
  const secrets = new KeyringSecretStore()
  const gateway = overrides.gateway ?? buildDefaultGateway(config, secrets)
  const getHosts =
    overrides.getHosts ??
    (config.hosts.length > 0
      ? () => Promise.resolve(config.hosts)
      : () => resolveRuntimeHosts(config, secrets))

  return createSshMcpServer({
    serverVersion: readPackageVersion(new URL('../package.json', import.meta.url)),
    useCases: createSshUseCases({ getHosts, gateway })
  })
}
