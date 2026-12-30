import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { validateBashReadOnly, validateBashSyntax } from '@ssh-mcp/bash-core'
import { SshBashRunner } from '@ssh-mcp/bash-core/ssh'
import type { ISecretStore } from '@ssh-mcp/keychain'
import { KeyringSecretStore } from '@ssh-mcp/keychain/keyring'
import { readPackageVersion } from '@ssh-mcp/mcp-kit/version'
import { validatePowerShellReadOnly, validatePowerShellSyntax } from '@ssh-mcp/powershell-core'
import { SshPowerShellRunner } from '@ssh-mcp/powershell-core/ssh'
import {
  buildSecretLookup,
  type ISshFileTransfer,
  type SshExecResult,
  type SshHostProfile,
  type SshTargetOs
} from '@ssh-mcp/ssh-core'
import { resolveRuntimeHosts, type SshRuntimeConfig } from '@ssh-mcp/ssh-core/config'
import { Ssh2FileTransfer, Ssh2Transport } from '@ssh-mcp/ssh-core/ssh'

import {
  createSshUseCases,
  type IShellStrategy,
  type ShellRunRequest
} from './application/use-cases'
import { createSshMcpServer } from './presentation/mcp-server'

export type ShellExecutor = (request: ShellRunRequest) => Promise<SshExecResult>

export interface SshContainerOverrides {
  readonly executors?: Readonly<Record<SshTargetOs, ShellExecutor>> | undefined
  readonly fileTransfer?: ISshFileTransfer | undefined
  readonly hasKeychainPassword?: ((profile: SshHostProfile) => Promise<boolean>) | undefined
  readonly getHosts?: (() => Promise<readonly SshHostProfile[]>) | undefined
}

function buildDefaultExecutors(
  config: SshRuntimeConfig,
  secrets: ISecretStore
): Readonly<Record<SshTargetOs, ShellExecutor>> {
  const transport = new Ssh2Transport({
    secrets,
    cliName: 'ssh-mcp',
    connectTimeoutMs: config.connectTimeoutMs,
    defaultMaxOutputBytes: config.maxOutputBytes
  })
  const powershell = new SshPowerShellRunner({
    transport,
    maxOutputBytes: config.maxOutputBytes
  })
  const bash = new SshBashRunner({
    transport,
    secrets,
    maxOutputBytes: config.maxOutputBytes,
    cliName: 'ssh-mcp'
  })

  return {
    windows: (req) =>
      powershell.executeScript(req.profile, req.script, {
        timeoutMs: req.timeoutMs,
        stopOnError: req.mode === 'write'
      }),
    linux: (req) =>
      bash.executeScript(req.profile, req.script, {
        timeoutMs: req.timeoutMs,
        sudo: req.sudo,
        strict: req.mode === 'write'
      })
  }
}

function createShellStrategies(
  executors: Readonly<Record<SshTargetOs, ShellExecutor>>
): Readonly<Record<SshTargetOs, IShellStrategy>> {
  return {
    windows: {
      shell: 'powershell',
      label: 'PowerShell',
      supportsSudo: false,
      validate: (script, mode) =>
        mode === 'read' ? validatePowerShellReadOnly(script) : validatePowerShellSyntax(script),
      execute: executors.windows
    },
    linux: {
      shell: 'bash',
      label: 'Bash',
      supportsSudo: true,
      validate: (script, mode) =>
        mode === 'read' ? validateBashReadOnly(script) : validateBashSyntax(script),
      execute: executors.linux
    }
  }
}

export function buildSshMcpServer(
  config: SshRuntimeConfig,
  overrides: SshContainerOverrides = {}
): McpServer {
  const secrets = new KeyringSecretStore()
  const executors = overrides.executors ?? buildDefaultExecutors(config, secrets)
  const fileTransfer =
    overrides.fileTransfer ??
    new Ssh2FileTransfer({
      secrets,
      cliName: 'ssh-mcp',
      connectTimeoutMs: config.connectTimeoutMs,
      defaultMaxTransferBytes: config.maxTransferBytes,
      defaultMaxOutputBytes: config.maxOutputBytes
    })
  const hasKeychainPassword =
    overrides.hasKeychainPassword ??
    ((profile: SshHostProfile) => secrets.hasSecret(buildSecretLookup(profile)))
  const getHosts =
    overrides.getHosts ??
    (config.hosts.length > 0
      ? () => Promise.resolve(config.hosts)
      : () => resolveRuntimeHosts(config, secrets))

  return createSshMcpServer({
    serverVersion: readPackageVersion(new URL('../package.json', import.meta.url)),
    useCases: createSshUseCases({
      getHosts,
      hasKeychainPassword,
      strategies: createShellStrategies(executors),
      fileTransfer
    })
  })
}
