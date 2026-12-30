import type { SshExecResult, SshHostProfile } from '@ssh-mcp/ssh-core'

export interface PowerShellExecOptions {
  readonly timeoutMs: number
  readonly stopOnError?: boolean | undefined
}

export interface IPowerShellGateway {
  executeScript(
    profile: SshHostProfile,
    validatedScript: string,
    options: PowerShellExecOptions
  ): Promise<SshExecResult>
  hasKeychainPassword(profile: SshHostProfile): Promise<boolean>
}
