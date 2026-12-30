import type { ISecretStore } from '@ssh-mcp/keychain'
import { readLineFromTerminal, readSecretFromTerminal } from '@ssh-mcp/keychain/keyring'
import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import { z } from 'zod'

import { buildSecretLookup, normalizeAlias } from './host-registry'
import type { SshHostProfile, SshTargetOs } from './types'

export interface SshHostCliDeps {
  readonly store?: ISecretStore | undefined
  readonly readLine?: ((prompt: string) => Promise<string>) | undefined
  readonly readSecret?: ((prompt: string) => Promise<string>) | undefined
  readonly testConnection?:
    ((profile: SshHostProfile) => Promise<{ readonly durationMs: number }>) | undefined
}

const OsSchema = z
  .string()
  .trim()
  .transform((value) => value.toLowerCase())
  .pipe(z.enum(['windows', 'linux']))

const ALIAS_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i

const HostInputSchema = z.object({
  alias: z
    .string()
    .trim()
    .regex(
      ALIAS_PATTERN,
      'Alias must start with a letter or digit and use only letters, numbers, ".", "_", or "-".'
    )
    .transform((value) => normalizeAlias(value)),
  os: OsSchema,
  host: z.string().trim().min(1),
  port: z.coerce.number().int().min(1).max(65_535),
  username: z.string().trim().min(1),
  description: z.string().trim().optional(),
  password: z.string().min(1)
})

const EditHostSchema = HostInputSchema.omit({ alias: true, password: true })

function keepOrReplace(raw: string, fallback: string): string {
  return raw.length > 0 ? raw : fallback
}

function resolveEditedDescription(raw: string, current: string | undefined): string | undefined {
  if (raw === '-') {
    return undefined
  }
  return raw.length > 0 ? raw : current
}

export async function promptHostInput(fixedOs: SshTargetOs | undefined, deps: SshHostCliDeps) {
  const readLine = deps.readLine ?? readLineFromTerminal
  const readSecret = deps.readSecret ?? readSecretFromTerminal
  const alias = await readLine('Host alias (for example app-01): ')
  const os = fixedOs ?? (await readLine('Target OS (windows/linux): '))
  const host = await readLine('Hostname or IP: ')
  const portRaw = await readLine('SSH port [22]: ')
  const username = await readLine('SSH username: ')
  const descriptionRaw = await readLine('Description (optional): ')
  const password = await readSecret('SSH password: ')

  const parsed = HostInputSchema.safeParse({
    alias,
    os,
    host,
    port: portRaw.length > 0 ? portRaw : 22,
    username,
    description: descriptionRaw.length > 0 ? descriptionRaw : undefined,
    password
  })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? 'Invalid host details.'
    throw new McpDomainError('VALIDATION', `Invalid SSH host entry: ${issue}`)
  }
  return parsed.data
}

export async function promptEditInput(
  current: SshHostProfile,
  fixedOs: SshTargetOs | undefined,
  deps: SshHostCliDeps
) {
  const readLine = deps.readLine ?? readLineFromTerminal
  const readSecret = deps.readSecret ?? readSecretFromTerminal
  const osRaw = fixedOs ?? (await readLine(`Target OS (windows/linux) [${current.os}]: `))
  const hostRaw = await readLine(`Hostname or IP [${current.host}]: `)
  const portRaw = await readLine(`SSH port [${String(current.port)}]: `)
  const userRaw = await readLine(`SSH username [${current.username}]: `)
  const descRaw = await readLine(
    `Description [${current.description ?? 'none'}] (enter "-" to clear): `
  )
  const newPassword = await readSecret('New SSH password (leave blank to keep current): ')

  const parsed = EditHostSchema.safeParse({
    os: keepOrReplace(osRaw, current.os),
    host: keepOrReplace(hostRaw, current.host),
    port: keepOrReplace(portRaw, String(current.port)),
    username: keepOrReplace(userRaw, current.username),
    description: resolveEditedDescription(descRaw, current.description)
  })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]?.message ?? 'Invalid host details.'
    throw new McpDomainError('VALIDATION', `Invalid SSH host entry: ${issue}`)
  }
  const updated: SshHostProfile = {
    alias: current.alias,
    host: parsed.data.host,
    port: parsed.data.port,
    username: parsed.data.username,
    os: parsed.data.os,
    keychainService: current.keychainService,
    ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {})
  }
  return { updated, newPassword }
}

export function isSecretSharedByOther(
  target: SshHostProfile,
  others: readonly SshHostProfile[]
): boolean {
  const targetLookup = buildSecretLookup(target)
  return others.some((item) => {
    const otherLookup = buildSecretLookup(item)
    return (
      otherLookup.service === targetLookup.service && otherLookup.account === targetLookup.account
    )
  })
}

export async function syncEditedPassword(
  store: ISecretStore,
  change: {
    readonly previous: SshHostProfile
    readonly updated: SshHostProfile
    readonly remainingOthers: readonly SshHostProfile[]
    readonly newPassword: string
  }
): Promise<void> {
  const oldLookup = buildSecretLookup(change.previous)
  const newLookup = buildSecretLookup(change.updated)
  const userChanged = change.previous.username !== change.updated.username
  const canDeleteOld =
    userChanged && !isSecretSharedByOther(change.previous, change.remainingOthers)

  if (change.newPassword.length > 0) {
    await store.setSecret(newLookup, change.newPassword)
    if (canDeleteOld) {
      await store.deleteSecret(oldLookup)
    }
    return
  }
  if (userChanged) {
    const existingSecret = await store.getSecret(oldLookup)
    if (existingSecret !== undefined) {
      await store.setSecret(newLookup, existingSecret)
      if (canDeleteOld) {
        await store.deleteSecret(oldLookup)
      }
    }
  }
}
