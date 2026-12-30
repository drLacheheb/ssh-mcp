import { readFileSync } from 'node:fs'

import type { ISecretStore } from '@ssh-mcp/keychain'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { z } from 'zod'

import { buildHostsLookup, DEFAULT_KEYCHAIN_SERVICE, filterHostsByOs } from './host-registry'
import { DEFAULT_MAX_TRANSFER_BYTES } from './sftp-path'
import type { SshHostProfile, SshTargetOs } from './types'

export interface SshRuntimeConfig {
  readonly hosts: readonly SshHostProfile[]
  readonly keychainService: string
  readonly connectTimeoutMs: number
  readonly maxOutputBytes: number
  readonly maxTransferBytes: number
}

export interface ReadSshRuntimeConfigOptions {
  readonly os?: SshTargetOs | undefined
  readonly hostsEnvVar?: string | undefined
  readonly hostsFileEnvVar?: string | undefined
}

const PositiveIntEnvSchema = z.coerce.number().int().positive()
const NonEmptyStringSchema = z.string().trim().min(1)
const HostEntrySchema = z.object({
  alias: NonEmptyStringSchema,
  host: NonEmptyStringSchema,
  username: NonEmptyStringSchema,
  port: z.number().int().positive().default(22),
  os: z.enum(['windows', 'linux']).optional(),
  keychainService: NonEmptyStringSchema.optional(),
  description: NonEmptyStringSchema.optional()
})
const HostListSchema = z.array(HostEntrySchema)

function parseEnvInt(raw: string | undefined, fallback: number): number {
  const parsed = PositiveIntEnvSchema.safeParse(raw)
  return parsed.success ? parsed.data : fallback
}

function readRawHostsJson(
  env: NodeJS.ProcessEnv,
  hostsEnvVar: string,
  hostsFileEnvVar: string
): { readonly source: string; readonly raw: string } | undefined {
  const inline = NonEmptyStringSchema.safeParse(env[hostsEnvVar])
  if (inline.success) {
    return { source: hostsEnvVar, raw: inline.data }
  }
  const filePath = NonEmptyStringSchema.safeParse(env[hostsFileEnvVar])
  if (!filePath.success) {
    return undefined
  }
  try {
    return { source: filePath.data, raw: readFileSync(filePath.data, 'utf8') }
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new McpDomainError(
      'VALIDATION',
      `Failed to read ${hostsFileEnvVar} (${filePath.data}): ${msg}`
    )
  }
}

function decodeHostsJson(input: {
  readonly source: string
  readonly raw: string
  readonly defaultOs?: SshTargetOs | undefined
  readonly defaultService: string
}): readonly SshHostProfile[] {
  let decoded: unknown
  try {
    decoded = JSON.parse(input.raw)
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error)
    throw new McpDomainError('VALIDATION', `Invalid SSH hosts JSON in ${input.source}: ${msg}`)
  }
  const parsed = HostListSchema.safeParse(decoded)
  if (!parsed.success) {
    throw new McpDomainError(
      'VALIDATION',
      `Invalid SSH hosts JSON in ${input.source}: ${parsed.error.issues[0]?.message ?? 'expected host array'}`
    )
  }
  return parsed.data.map((item) => {
    const resolvedOs = item.os ?? input.defaultOs
    if (!resolvedOs) {
      throw new McpDomainError(
        'VALIDATION',
        `Host "${item.alias}" in ${input.source} must specify os ("windows" or "linux").`
      )
    }
    return {
      alias: item.alias.toLowerCase(),
      host: item.host,
      port: item.port,
      username: item.username,
      os: resolvedOs,
      keychainService: item.keychainService ?? input.defaultService,
      ...(item.description !== undefined ? { description: item.description } : {})
    }
  })
}

export function readSshRuntimeConfig(
  env: NodeJS.ProcessEnv,
  options: ReadSshRuntimeConfigOptions = {}
): SshRuntimeConfig {
  const serviceParsed = NonEmptyStringSchema.safeParse(env.SSH_KEYCHAIN_SERVICE)
  const keychainService = serviceParsed.success ? serviceParsed.data : DEFAULT_KEYCHAIN_SERVICE
  const rawSource = readRawHostsJson(
    env,
    options.hostsEnvVar ?? 'SSH_HOSTS_JSON',
    options.hostsFileEnvVar ?? 'SSH_HOSTS_FILE'
  )
  const decoded = rawSource
    ? decodeHostsJson({ ...rawSource, defaultOs: options.os, defaultService: keychainService })
    : []
  const hosts = options.os ? filterHostsByOs(decoded, options.os) : decoded

  return {
    hosts,
    keychainService,
    connectTimeoutMs: parseEnvInt(env.SSH_CONNECT_TIMEOUT_MS, 10_000),
    maxOutputBytes: parseEnvInt(env.SSH_MAX_OUTPUT_BYTES, 16 * 1024),
    maxTransferBytes: parseEnvInt(env.SSH_MAX_TRANSFER_BYTES, DEFAULT_MAX_TRANSFER_BYTES)
  }
}

export async function loadAllKeychainHosts(
  store: ISecretStore,
  defaultOs?: SshTargetOs,
  keychainService = DEFAULT_KEYCHAIN_SERVICE
): Promise<readonly SshHostProfile[]> {
  const lookup = buildHostsLookup(keychainService)
  const raw = await store.getSecret(lookup)
  if (!raw) {
    return []
  }
  return decodeHostsJson({
    source: `OS keychain (${lookup.service}:${lookup.account})`,
    raw,
    defaultOs,
    defaultService: keychainService
  })
}

export async function saveKeychainHosts(
  store: ISecretStore,
  hosts: readonly SshHostProfile[],
  keychainService = DEFAULT_KEYCHAIN_SERVICE
): Promise<void> {
  const lookup = buildHostsLookup(keychainService)
  if (hosts.length === 0) {
    await store.deleteSecret(lookup)
    return
  }
  await store.setSecret(lookup, JSON.stringify(hosts))
}

export async function resolveRuntimeHosts(
  config: SshRuntimeConfig,
  store: ISecretStore,
  os?: SshTargetOs
): Promise<readonly SshHostProfile[]> {
  if (config.hosts.length > 0) {
    return os ? filterHostsByOs(config.hosts, os) : config.hosts
  }
  const stored = await loadAllKeychainHosts(store, os, config.keychainService)
  return os ? filterHostsByOs(stored, os) : stored
}
