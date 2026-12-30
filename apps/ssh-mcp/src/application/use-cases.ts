import { type BashExecOptions, validateBashReadOnly, validateBashSyntax } from '@ssh-mcp/bash-core'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import {
  type PowerShellExecOptions,
  validatePowerShellReadOnly,
  validatePowerShellSyntax
} from '@ssh-mcp/powershell-core'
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

export interface ISshShellGateway {
  executePowerShell(
    profile: SshHostProfile,
    validatedScript: string,
    options: PowerShellExecOptions
  ): Promise<SshExecResult>
  executeBash(
    profile: SshHostProfile,
    validatedScript: string,
    options: BashExecOptions
  ): Promise<SshExecResult>
  hasKeychainPassword(profile: SshHostProfile): Promise<boolean>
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
  readonly gateway: ISshShellGateway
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
  validate: () => Promise<string>
): Promise<string> {
  try {
    return await validate()
  } catch (error: unknown) {
    if (error instanceof McpDomainError) {
      const shell = profile.os === 'windows' ? 'PowerShell' : 'Bash'
      throw new McpDomainError(
        error.code,
        `Host "${profile.alias}" (${profile.os}/${shell}): ${error.message}`,
        error.recoveryHint
      )
    }
    throw error
  }
}

async function executeForOs(
  gateway: ISshShellGateway,
  profile: SshHostProfile,
  opts: {
    readonly script: string
    readonly mode: 'read' | 'write'
    readonly sudo: boolean
    readonly timeoutMs: number
  }
): Promise<SshExecResult> {
  if (profile.os === 'windows') {
    if (opts.sudo) {
      throw new McpDomainError(
        'VALIDATION',
        `sudo=true is only supported on Linux hosts, not Windows host "${profile.alias}".`
      )
    }
    const validated = await validateWithHostContext(profile, () =>
      opts.mode === 'read'
        ? validatePowerShellReadOnly(opts.script)
        : validatePowerShellSyntax(opts.script)
    )
    return gateway.executePowerShell(profile, validated, {
      timeoutMs: opts.timeoutMs,
      stopOnError: opts.mode === 'write'
    })
  }
  const validated = await validateWithHostContext(profile, () =>
    opts.mode === 'read' ? validateBashReadOnly(opts.script) : validateBashSyntax(opts.script)
  )
  return gateway.executeBash(profile, validated, {
    timeoutMs: opts.timeoutMs,
    sudo: opts.sudo,
    strict: opts.mode === 'write'
  })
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
  const result = await executeForOs(deps.gateway, profile, {
    script: input.script,
    mode,
    sudo: useSudo,
    timeoutMs
  })

  return {
    host: profile.alias,
    os: profile.os,
    shell: profile.os === 'windows' ? 'powershell' : 'bash',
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
        (profile) => deps.gateway.hasKeychainPassword(profile),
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
