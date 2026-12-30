import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import {
  checkHostsKeychainStatus,
  resolveAllowedHost,
  type SshExecResult,
  type SshHostProfile,
  type SshHostStatus,
  type SshShellKind,
  type SshTargetOs
} from '@ssh-mcp/ssh-core'

const DEFAULT_TIMEOUT_SECONDS = 30
const MIN_TIMEOUT_SECONDS = 5
const MAX_TIMEOUT_SECONDS = 90

export interface ShellRunRequest {
  readonly profile: SshHostProfile
  readonly script: string
  readonly mode: 'read' | 'write'
  readonly sudo: boolean
  readonly timeoutMs: number
}

export interface IShellStrategy {
  readonly shell: SshShellKind
  readonly label: string
  readonly supportsSudo: boolean
  validate(script: string, mode: 'read' | 'write'): Promise<string>
  execute(request: ShellRunRequest): Promise<SshExecResult>
}

export interface ListHostsOutput {
  readonly hosts: readonly SshHostStatus[]
}

export interface RunReadOnlyInput {
  readonly host: string
  readonly script: string
  readonly sudo?: boolean | undefined
  readonly timeoutSeconds?: number | undefined
}

export interface RunWriteInput extends RunReadOnlyInput {
  readonly confirm: boolean
}

export interface RunSshOutput {
  readonly host: string
  readonly os: SshTargetOs
  readonly shell: SshShellKind
  readonly mode: 'read' | 'write'
  readonly sudo: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly truncated: boolean
}

export interface SshUseCases {
  listHosts(): Promise<ListHostsOutput>
  runReadOnly(input: RunReadOnlyInput): Promise<RunSshOutput>
  runWrite(input: RunWriteInput): Promise<RunSshOutput>
}

export interface SshUseCasesDeps {
  readonly getHosts: () => Promise<readonly SshHostProfile[]>
  readonly hasKeychainPassword: (profile: SshHostProfile) => Promise<boolean>
  readonly strategies: Readonly<Record<SshTargetOs, IShellStrategy>>
}

function resolveTimeoutMs(timeoutSeconds: number | undefined): number {
  const seconds = timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS
  if (seconds < MIN_TIMEOUT_SECONDS || seconds > MAX_TIMEOUT_SECONDS) {
    throw new McpDomainError(
      'VALIDATION',
      `timeoutSeconds must be between ${String(MIN_TIMEOUT_SECONDS)} and ${String(MAX_TIMEOUT_SECONDS)}.`
    )
  }
  return seconds * 1000
}

async function validateWithHostContext(
  profile: SshHostProfile,
  shellLabel: string,
  validate: () => Promise<string>
): Promise<string> {
  try {
    return await validate()
  } catch (error: unknown) {
    if (error instanceof McpDomainError) {
      throw new McpDomainError(
        error.code,
        `Host "${profile.alias}" (${profile.os}/${shellLabel}): ${error.message}`,
        error.recoveryHint
      )
    }
    throw error
  }
}

async function runValidatedScript(
  deps: SshUseCasesDeps,
  input: RunReadOnlyInput,
  mode: 'read' | 'write'
): Promise<RunSshOutput> {
  const hosts = await deps.getHosts()
  const profile = resolveAllowedHost(hosts, input.host)
  const timeoutMs = resolveTimeoutMs(input.timeoutSeconds)
  const useSudo = input.sudo ?? false
  const strategy = deps.strategies[profile.os]

  if (useSudo && !strategy.supportsSudo) {
    throw new McpDomainError(
      'VALIDATION',
      `sudo=true is not supported on ${profile.os} host "${profile.alias}".`
    )
  }

  const validatedScript = await validateWithHostContext(profile, strategy.label, () =>
    strategy.validate(input.script, mode)
  )
  const result = await strategy.execute({
    profile,
    script: validatedScript,
    mode,
    sudo: useSudo,
    timeoutMs
  })

  return {
    host: profile.alias,
    os: profile.os,
    shell: strategy.shell,
    mode,
    sudo: useSudo,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    durationMs: result.durationMs,
    truncated: result.truncated
  }
}

export function createSshUseCases(deps: SshUseCasesDeps): SshUseCases {
  return {
    async listHosts(): Promise<ListHostsOutput> {
      const configuredHosts = await deps.getHosts()
      const hosts = await checkHostsKeychainStatus(
        configuredHosts,
        deps.hasKeychainPassword,
        'ssh-mcp'
      )
      return { hosts }
    },

    runReadOnly(input: RunReadOnlyInput): Promise<RunSshOutput> {
      return runValidatedScript(deps, input, 'read')
    },

    runWrite(input: RunWriteInput): Promise<RunSshOutput> {
      if (!input.confirm) {
        throw new McpDomainError(
          'VALIDATION',
          'Write execution requires confirm=true.',
          'Review the script with the user and retry ssh_run_write with confirm=true.'
        )
      }
      return runValidatedScript(deps, input, 'write')
    }
  }
}
