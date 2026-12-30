import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import {
  buildSecretLookup,
  buildStorePasswordHint,
  type ISshTransport,
  type SshExecResult,
  type SshHostProfile
} from '@ssh-mcp/ssh-core'

import type { BashExecOptions, IBashGateway } from './types'

const BASH_STDIN_COMMAND = 'bash --noprofile --norc -s'

export interface SshBashRunnerOptions {
  readonly transport: ISshTransport
  readonly secrets: ISecretStore
  readonly maxOutputBytes: number
  readonly cliName?: string | undefined
}

function wrapBashSession(script: string, strict: boolean): string {
  return strict ? `set -eo pipefail\n${script}\n` : `${script}\n`
}

function buildSudoCommand(payload: string): string {
  const encoded = Buffer.from(payload, 'utf8').toString('base64')
  return `sudo -S -p '' bash --noprofile --norc -c "printf '%s' '${encoded}' | base64 -d | ${BASH_STDIN_COMMAND}"`
}

export class SshBashRunner implements IBashGateway {
  readonly #transport: ISshTransport
  readonly #secrets: ISecretStore
  readonly #maxOutputBytes: number
  readonly #cliName: string | undefined

  constructor(options: SshBashRunnerOptions) {
    this.#transport = options.transport
    this.#secrets = options.secrets
    this.#maxOutputBytes = options.maxOutputBytes
    this.#cliName = options.cliName
  }

  async executeScript(
    profile: SshHostProfile,
    validatedScript: string,
    options: BashExecOptions
  ): Promise<SshExecResult> {
    const payload = wrapBashSession(validatedScript, options.strict ?? false)
    if (!options.sudo) {
      return this.#transport.exec(profile, {
        command: BASH_STDIN_COMMAND,
        stdin: payload,
        timeoutMs: options.timeoutMs,
        maxOutputBytes: this.#maxOutputBytes
      })
    }

    const password = await this.#secrets.getSecret(buildSecretLookup(profile))
    if (!password) {
      throw new McpDomainError(
        'AUTHENTICATION',
        `No SSH password found in OS keychain for host "${profile.alias}" (user "${profile.username}").`,
        buildStorePasswordHint(profile, this.#cliName)
      )
    }
    return this.#transport.exec(profile, {
      command: buildSudoCommand(payload),
      stdin: `${password}\n`,
      timeoutMs: options.timeoutMs,
      maxOutputBytes: this.#maxOutputBytes
    })
  }

  hasKeychainPassword(profile: SshHostProfile): Promise<boolean> {
    return this.#secrets.hasSecret(buildSecretLookup(profile))
  }
}
