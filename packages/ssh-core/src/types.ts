export type SshTargetOs = 'windows' | 'linux'

export interface SshHostProfile {
  readonly alias: string
  readonly host: string
  readonly port: number
  readonly username: string
  readonly os: SshTargetOs
  readonly keychainService: string
  readonly description?: string | undefined
}

export interface SshExecOptions {
  readonly command: string
  readonly stdin?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly maxOutputBytes?: number | undefined
}

export interface SshExecResult {
  readonly hostAlias: string
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly truncated: boolean
}

export interface ISshTransport {
  exec(profile: SshHostProfile, options: SshExecOptions): Promise<SshExecResult>
}
