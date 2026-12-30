import type { ISecretStore } from '@ssh-mcp/keychain'
import { KeyringSecretStore, readSecretFromTerminal } from '@ssh-mcp/keychain/keyring'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'

import {
  loadAllKeychainHosts,
  resolveRuntimeHosts,
  saveKeychainHosts,
  type SshRuntimeConfig
} from './config'
import {
  isSecretSharedByOther,
  promptEditInput,
  promptHostInput,
  type SshHostCliDeps,
  syncEditedPassword
} from './host-cli-prompts'
import { buildSecretLookup, normalizeAlias, resolveAllowedHost } from './host-registry'
import { Ssh2Transport } from './ssh-client'
import type { SshHostProfile, SshTargetOs } from './types'

export type { SshHostCliDeps } from './host-cli-prompts'

export interface SshHostCliContext {
  readonly config: SshRuntimeConfig
  readonly os?: SshTargetOs | undefined
  readonly cliName: string
  readonly version?: string | undefined
}

function matchesTarget(
  entry: SshHostProfile,
  target: { readonly alias: string; readonly os?: SshTargetOs | undefined }
): boolean {
  const aliasMatches = normalizeAlias(entry.alias) === normalizeAlias(target.alias)
  return target.os ? aliasMatches && entry.os === target.os : aliasMatches
}

function requireAlias(args: readonly string[], ctx: SshHostCliContext, flag: string): string {
  const alias = args[1]?.trim()
  if (!alias) {
    throw new McpDomainError(
      'VALIDATION',
      `Missing host alias. Usage: ${ctx.cliName} ${flag} <alias>`
    )
  }
  return alias
}

function printHelp(ctx: SshHostCliContext): void {
  console.info(
    [
      `Usage: ${ctx.cliName} [option]`,
      '',
      'Run with no arguments to start the MCP stdio server.',
      '',
      'Options:',
      '  --add-host                 Add or update an SSH host and password in the OS keychain',
      '  --edit-host <alias>        Edit a stored SSH host (press Enter to keep current values)',
      '  --list-hosts               List configured SSH hosts and keychain readiness',
      '  --test-host <alias>        Test SSH login and keychain password for a host',
      '  --set-password <alias>     Update the stored OS keychain password for a host',
      '  --remove-host <alias>      Remove a host and its password from the OS keychain',
      '  --delete-password <alias>  Delete only the stored password for a host',
      '  -v, --version              Print version',
      '  -h, --help                 Show this help message'
    ].join('\n')
  )
}

async function runAddHost(
  ctx: SshHostCliContext,
  store: ISecretStore,
  deps: SshHostCliDeps
): Promise<void> {
  const input = await promptHostInput(ctx.os, deps)
  const profile: SshHostProfile = {
    alias: input.alias,
    host: input.host,
    port: input.port,
    username: input.username,
    os: input.os,
    keychainService: ctx.config.keychainService,
    ...(input.description !== undefined ? { description: input.description } : {})
  }
  const existing = await loadAllKeychainHosts(store, ctx.os, ctx.config.keychainService)
  const matchKey = { alias: profile.alias, os: ctx.os }
  const previous = existing.find((item) => matchesTarget(item, matchKey))
  const others = existing.filter((item) => !matchesTarget(item, matchKey))
  await saveKeychainHosts(store, [...others, profile], ctx.config.keychainService)
  if (
    previous &&
    previous.username !== profile.username &&
    !isSecretSharedByOther(previous, others)
  ) {
    await store.deleteSecret(buildSecretLookup(previous))
  }
  await store.setSecret(buildSecretLookup(profile), input.password)
  console.info(
    `Saved SSH host "${profile.alias}" [${profile.os}] (${profile.username}@${profile.host}:${String(profile.port)}) and password in OS keychain.`
  )
}

async function runEditHost(
  input: { readonly alias: string; readonly ctx: SshHostCliContext },
  store: ISecretStore,
  deps: SshHostCliDeps
): Promise<void> {
  const { ctx } = input
  const existing = await loadAllKeychainHosts(store, ctx.os, ctx.config.keychainService)
  const scoped = ctx.os ? existing.filter((item) => item.os === ctx.os) : existing
  const current = resolveAllowedHost(scoped, input.alias)
  const { updated, newPassword } = await promptEditInput(current, ctx.os, deps)
  const matchKey = { alias: current.alias, os: current.os }
  const remainingOthers = existing.filter((item) => !matchesTarget(item, matchKey))
  const nextHosts = existing.map((item) => (matchesTarget(item, matchKey) ? updated : item))
  await saveKeychainHosts(store, nextHosts, ctx.config.keychainService)
  await syncEditedPassword(store, { previous: current, updated, remainingOthers, newPassword })
  console.info(
    `Updated SSH host "${updated.alias}" [${updated.os}] (${updated.username}@${updated.host}:${String(updated.port)}) in OS keychain.`
  )
}

async function runListHosts(ctx: SshHostCliContext, store: ISecretStore): Promise<void> {
  const hosts = await resolveRuntimeHosts(ctx.config, store, ctx.os)
  if (hosts.length === 0) {
    const label = ctx.os ? `${ctx.os} ` : ''
    console.info(`No ${label}SSH hosts configured. Add one with: ${ctx.cliName} --add-host`)
    return
  }
  for (const host of hosts) {
    const ready = await store.hasSecret(buildSecretLookup(host))
    const desc = host.description ? ` (${host.description})` : ''
    console.info(
      `${host.alias} [${host.os}]: ${host.username}@${host.host}:${String(host.port)} [keychain: ${ready ? 'ready' : 'missing'}]${desc}`
    )
  }
}

async function runSetPassword(
  input: { readonly alias: string; readonly ctx: SshHostCliContext },
  store: ISecretStore,
  deps: SshHostCliDeps
): Promise<void> {
  const hosts = await resolveRuntimeHosts(input.ctx.config, store, input.ctx.os)
  const profile = resolveAllowedHost(hosts, input.alias)
  const lookup = buildSecretLookup(profile)
  const reader = deps.readSecret ?? readSecretFromTerminal
  const password = await reader(
    `Enter SSH password for ${profile.username}@${profile.alias} (${profile.host}): `
  )
  await store.setSecret(lookup, password)
  console.info(
    `Stored SSH password in OS keychain (service "${lookup.service}", account "${lookup.account}").`
  )
}

async function runRemoveHost(
  alias: string,
  ctx: SshHostCliContext,
  store: ISecretStore
): Promise<void> {
  const existing = await loadAllKeychainHosts(store, ctx.os, ctx.config.keychainService)
  const scoped = ctx.os ? existing.filter((item) => item.os === ctx.os) : existing
  const target = resolveAllowedHost(scoped, alias)
  const matchKey = { alias: target.alias, os: target.os }
  const remaining = existing.filter((item) => !matchesTarget(item, matchKey))
  await saveKeychainHosts(store, remaining, ctx.config.keychainService)
  if (!isSecretSharedByOther(target, remaining)) {
    await store.deleteSecret(buildSecretLookup(target))
  }
  console.info(
    `Removed SSH host "${target.alias}" [${target.os}] and its password from OS keychain.`
  )
}

async function runDeletePassword(
  alias: string,
  ctx: SshHostCliContext,
  store: ISecretStore
): Promise<void> {
  const hosts = await resolveRuntimeHosts(ctx.config, store, ctx.os)
  const profile = resolveAllowedHost(hosts, alias)
  const lookup = buildSecretLookup(profile)
  const deleted = await store.deleteSecret(lookup)
  console.info(
    deleted
      ? `Deleted SSH password from OS keychain (service "${lookup.service}", account "${lookup.account}").`
      : `No stored SSH password found for service "${lookup.service}", account "${lookup.account}".`
  )
}

async function runTestHost(
  input: { readonly alias: string; readonly ctx: SshHostCliContext },
  store: ISecretStore,
  deps: SshHostCliDeps
): Promise<void> {
  const hosts = await resolveRuntimeHosts(input.ctx.config, store, input.ctx.os)
  const profile = resolveAllowedHost(hosts, input.alias)
  const tester =
    deps.testConnection ??
    ((target: SshHostProfile) =>
      new Ssh2Transport({
        secrets: store,
        cliName: input.ctx.cliName,
        connectTimeoutMs: input.ctx.config.connectTimeoutMs
      }).testConnection(target))
  const { durationMs } = await tester(profile)
  console.info(
    `SSH connection OK for "${profile.alias}" [${profile.os}] (${profile.username}@${profile.host}:${String(profile.port)}) in ${String(durationMs)}ms.`
  )
}

async function runHostCommand(
  args: readonly string[],
  ctx: SshHostCliContext,
  deps: SshHostCliDeps
): Promise<boolean> {
  const flag = args[0] ?? ''
  const store = deps.store ?? new KeyringSecretStore()
  switch (flag) {
    case '--add-host':
      await runAddHost(ctx, store, deps)
      return true
    case '--edit-host':
      await runEditHost({ alias: requireAlias(args, ctx, flag), ctx }, store, deps)
      return true
    case '--list-hosts':
      await runListHosts(ctx, store)
      return true
    case '--test-host':
      await runTestHost({ alias: requireAlias(args, ctx, flag), ctx }, store, deps)
      return true
    case '--set-password':
      await runSetPassword({ alias: requireAlias(args, ctx, flag), ctx }, store, deps)
      return true
    case '--remove-host':
      await runRemoveHost(requireAlias(args, ctx, flag), ctx, store)
      return true
    case '--delete-password':
      await runDeletePassword(requireAlias(args, ctx, flag), ctx, store)
      return true
    default:
      throw new McpDomainError(
        'VALIDATION',
        `Unknown option "${flag}".`,
        `Run ${ctx.cliName} --help to see available options.`
      )
  }
}

export function handleSshHostCli(
  args: readonly string[],
  ctx: SshHostCliContext,
  deps: SshHostCliDeps = {}
): Promise<boolean> {
  const flag = args[0]
  if (!flag) {
    return Promise.resolve(false)
  }
  if (flag === '-h' || flag === '--help') {
    printHelp(ctx)
    return Promise.resolve(true)
  }
  if (flag === '-v' || flag === '--version') {
    console.info(`${ctx.cliName} ${ctx.version ?? '0.1.0'}`)
    return Promise.resolve(true)
  }
  return runHostCommand(args, ctx, deps)
}
