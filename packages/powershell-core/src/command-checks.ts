import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Node } from 'web-tree-sitter'

import {
  ALLOWED_EXTRA_CMDLETS,
  ALLOWED_IPCONFIG_FLAGS,
  ALLOWED_NET_SUBCOMMANDS,
  ALLOWED_READ_ONLY_APPS,
  ALLOWED_READ_ONLY_VERBS,
  ALLOWED_SC_SUBCOMMANDS
} from './policy'

const CANONICAL_CMDLET_PATTERN = /^([a-z]+)-[a-z0-9]+$/
const FOREACH_CMDLETS = new Set(['foreach-object', 'foreach', '%'])
const FOREACH_BLOCK_PARAMS = new Set([
  '-begin',
  '-process',
  '-end',
  '-parallel',
  '-remainingscripts'
])
const MODULE_NAME_PATTERN = /^[a-z0-9._-]+$/i
const MODULE_FILE_EXTENSION = /\.(?:psm1|psd1|ps1|dll|cdxml)$/i
const ALLOWED_IMPORT_MODULE_PARAMS = new Set(['-name', '-erroraction', '-ea', '-verbose'])

export const RECOVERY_HINT =
  'Use canonical read-only PowerShell cmdlets (Get-*, Test-*, Select-*, Where-*, Sort-*, Format-*, ConvertTo-Json) or use ssh_run_write with confirm=true for state-changing commands.'

export function forbidPowerShell(reason: string): never {
  throw new McpDomainError('FORBIDDEN', reason, RECOVERY_HINT)
}

export function hasDescendantType(node: Node, type: string): boolean {
  if (node.type === type) {
    return true
  }
  return node.namedChildren.some((child) => hasDescendantType(child, type))
}

function extractCommandArgs(commandNode: Node): readonly string[] {
  const elements = commandNode.childForFieldName('command_elements')
  if (!elements) {
    return []
  }
  return elements.namedChildren
    .filter((child) => child.type !== 'command_argument_sep')
    .map((child) => child.text.trim())
    .filter((text) => text.length > 0)
}

function isAllowedNetRead(firstArg: string, args: readonly string[]): boolean {
  const withinArgLimit = args.length >= 1 && args.length <= 2
  return (
    withinArgLimit &&
    ALLOWED_NET_SUBCOMMANDS.has(firstArg) &&
    !args.some((arg) => arg.includes('/'))
  )
}

function validateImportModule(args: readonly string[]): void {
  let seenName = false
  for (let i = 0; i < args.length; i += 1) {
    const raw = (args[i] ?? '').replace(/^['"]|['"]$/g, '')
    if (raw.startsWith('-')) {
      if (!ALLOWED_IMPORT_MODULE_PARAMS.has(raw.toLowerCase())) {
        forbidPowerShell(`Import-Module parameter blocked in read-only mode: ${raw}`)
      }
      if (raw.toLowerCase() === '-erroraction' || raw.toLowerCase() === '-ea') {
        i += 1
      }
      continue
    }
    if (!MODULE_NAME_PATTERN.test(raw) || MODULE_FILE_EXTENSION.test(raw)) {
      forbidPowerShell(`Import-Module path or script module is blocked in read-only mode: ${raw}`)
    }
    seenName = true
  }
  if (!seenName) {
    forbidPowerShell('Import-Module requires an explicit module name in read-only mode.')
  }
}

function validateNativeApp(rawExe: string, args: readonly string[]): boolean {
  const baseName = rawExe.replace(/\.exe$/, '')
  if (ALLOWED_READ_ONLY_APPS.has(baseName)) {
    return true
  }
  if (baseName === 'ipconfig') {
    return args.every((arg) => ALLOWED_IPCONFIG_FLAGS.has(arg.toLowerCase()))
  }
  const firstArg = args[0]?.toLowerCase() ?? ''
  if (rawExe === 'sc.exe') {
    return ALLOWED_SC_SUBCOMMANDS.has(firstArg)
  }
  if (baseName === 'appcmd') {
    return firstArg === 'list'
  }
  return baseName === 'net' && isAllowedNetRead(firstArg, args)
}

function validateCanonicalCmdlet(rawName: string, lower: string): boolean {
  if (ALLOWED_EXTRA_CMDLETS.has(lower)) {
    return true
  }
  const cmdletMatch = CANONICAL_CMDLET_PATTERN.exec(lower)
  if (!cmdletMatch) {
    return false
  }
  const verb = cmdletMatch[1] ?? ''
  if (!ALLOWED_READ_ONLY_VERBS.has(verb)) {
    forbidPowerShell(`Write or non-read-only PowerShell cmdlet blocked: ${rawName}`)
  }
  return true
}

function validateForEachCommand(node: Node): void {
  const elements = node.childForFieldName('command_elements')
  const items =
    elements?.namedChildren.filter(
      (child) => child.type !== 'command_argument_sep' && child.type !== 'redirection'
    ) ?? []
  let hasScriptBlock = false
  for (const item of items) {
    if (hasDescendantType(item, 'script_block_expression')) {
      hasScriptBlock = true
      continue
    }
    if (
      item.type === 'command_parameter' &&
      FOREACH_BLOCK_PARAMS.has(item.text.trim().toLowerCase())
    ) {
      continue
    }
    forbidPowerShell(
      `ForEach-Object member invocation or non-scriptblock argument is blocked in read-only mode: ${item.text}`
    )
  }
  if (!hasScriptBlock) {
    forbidPowerShell('ForEach-Object requires a script block ({ ... }) in read-only mode.')
  }
}

export function validatePowerShellCommand(node: Node): void {
  const nameNode = node.childForFieldName('command_name')
  if (nameNode?.type !== 'command_name') {
    forbidPowerShell('Dynamic or expression-based command names are blocked in read-only mode.')
  }
  if (hasDescendantType(nameNode, 'escape_character')) {
    forbidPowerShell(`Backtick-escaped command name is blocked: ${nameNode.text}`)
  }
  const rawName = nameNode.text.trim()
  const lower = rawName.toLowerCase()
  if (FOREACH_CMDLETS.has(lower)) {
    validateForEachCommand(node)
    return
  }
  const args = extractCommandArgs(node)
  if (lower === 'import-module' || lower === 'ipmo') {
    validateImportModule(args)
    return
  }
  if (validateCanonicalCmdlet(rawName, lower)) {
    return
  }
  const rawExe = lower.replace(/^.*[\\/]/, '')
  if (validateNativeApp(rawExe, args)) {
    return
  }
  forbidPowerShell(`Command or alias not allowed in read-only mode: ${rawName}`)
}
