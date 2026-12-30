import type { SshExecResult, SshHostProfile } from '@ssh-mcp/ssh-core'

export interface IPowerShellGateway {
  executeScript(
    profile: SshHostProfile,
    validatedScript: string,
    timeoutMs: number
  ): Promise<SshExecResult>
  hasKeychainPassword(profile: SshHostProfile): Promise<boolean>
}
