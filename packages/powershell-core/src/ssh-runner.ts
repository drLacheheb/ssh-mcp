import type { ISecretStore } from '@ssh-mcp/keychain'
import {
  buildSecretLookup,
  type ISshTransport,
  type SshExecResult,
  type SshHostProfile
} from '@ssh-mcp/ssh-core'

import type { IPowerShellGateway, PowerShellExecOptions } from './types'

const POWERSHELL_STDIN_COMMAND = 'powershell.exe -NoProfile -NonInteractive -Command -'

export interface SshPowerShellRunnerOptions {
  readonly transport: ISshTransport
  readonly secrets: ISecretStore
  readonly maxOutputBytes: number
}

function wrapUtf8Session(script: string, stopOnError: boolean): string {
  const errorPref = stopOnError ? 'Stop' : 'Continue'
  return [
    'chcp.com 65001 > $null 2>&1',
    '$global:LASTEXITCODE = 0',
    `$ErrorActionPreference = '${errorPref}'`,
    '$__sshMcpUtf8 = New-Object System.Text.UTF8Encoding $false',
    '[Console]::InputEncoding = $__sshMcpUtf8',
    '[Console]::OutputEncoding = $__sshMcpUtf8',
    '$OutputEncoding = $__sshMcpUtf8',
    script
  ].join('\n')
}

export class SshPowerShellRunner implements IPowerShellGateway {
  readonly #transport: ISshTransport
  readonly #secrets: ISecretStore
  readonly #maxOutputBytes: number

  constructor(options: SshPowerShellRunnerOptions) {
    this.#transport = options.transport
    this.#secrets = options.secrets
    this.#maxOutputBytes = options.maxOutputBytes
  }

  executeScript(
    profile: SshHostProfile,
    validatedScript: string,
    options: PowerShellExecOptions
  ): Promise<SshExecResult> {
    return this.#transport.exec(profile, {
      command: POWERSHELL_STDIN_COMMAND,
      stdin: `${wrapUtf8Session(validatedScript, options.stopOnError ?? false)}\n`,
      timeoutMs: options.timeoutMs,
      maxOutputBytes: this.#maxOutputBytes
    })
  }

  hasKeychainPassword(profile: SshHostProfile): Promise<boolean> {
    return this.#secrets.hasSecret(buildSecretLookup(profile))
  }
}
