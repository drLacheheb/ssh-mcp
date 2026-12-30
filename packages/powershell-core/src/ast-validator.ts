import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Node } from 'web-tree-sitter'

import { parsePowerShell } from './parser'
import {
  ALLOWED_EXTRA_CMDLETS,
  ALLOWED_IPCONFIG_FLAGS,
  ALLOWED_NET_SUBCOMMANDS,
  ALLOWED_PURE_METHODS,
  ALLOWED_READ_ONLY_APPS,
  ALLOWED_READ_ONLY_VERBS,
  ALLOWED_SC_SUBCOMMANDS,
  ALLOWED_STATIC_TYPES,
  BLOCKED_AST_NODES
} from './policy'

export const MAX_SCRIPT_CHARS = 8_000

const CANONICAL_CMDLET_PATTERN = /^([a-z]+)-[a-z0-9]+$/
const FOREACH_CMDLETS = new Set(['foreach-object', 'foreach', '%'])
const FOREACH_BLOCK_PARAMS = new Set([
  '-begin',
  '-process',
  '-end',
  '-parallel',
  '-remainingscripts'
])
const RECOVERY_HINT =
  'Use canonical read-only PowerShell cmdlets (Get-*, Test-*, Select-*, Where-*, Sort-*, Format-*, ConvertTo-Json) or use ssh_run_write with confirm=true for state-changing commands.'

function forbid(reason: string): never {
  throw new McpDomainError('FORBIDDEN', reason, RECOVERY_HINT)
}

function assertScriptBasics(script: string): string {
  const trimmed = script.trim()
  if (trimmed.length === 0) {
    throw new McpDomainError('VALIDATION', 'PowerShell script must not be empty.')
  }
  if (trimmed.includes('\0')) {
    throw new McpDomainError('VALIDATION', 'PowerShell script must not contain null bytes.')
  }
  if (trimmed.length > MAX_SCRIPT_CHARS) {
    throw new McpDomainError(
      'VALIDATION',
      `PowerShell script exceeds maximum length (${String(MAX_SCRIPT_CHARS)} chars).`
    )
  }
  return trimmed
}

function hasDescendantType(node: Node, type: string): boolean {
  if (node.type === type) {
    return true
  }
  return node.namedChildren.some((child) => hasDescendantType(child, type))
}

function validateAssignment(node: Node): void {
  const left = node.namedChildren.find((child) => child.type === 'left_assignment_expression')
  if (!left) {
    forbid('Unsupported assignment expression in read-only mode.')
  }
  const hasDisallowedLeft =
    hasDescendantType(left, 'member_access') || hasDescendantType(left, 'element_access')
  if (hasDisallowedLeft) {
    forbid(`Mutating property or index assignment is blocked: ${left.text}`)
  }
  const trimmed = left.text.trim()
  if (!trimmed.startsWith('$') || trimmed.includes(':')) {
    forbid(`Scoped or drive variable assignment is blocked: ${trimmed}`)
  }
}

function isCollectionPipelineInvocation(node: Node | undefined): boolean {
  return (
    node?.type === 'invocation_foreach_expression' || node?.type === 'invocation_where_expression'
  )
}

function validateStaticType(target: Node, methodName: string): void {
  if (target.type !== 'type_literal') {
    return
  }
  const typeName = target.text
    .replace(/^\[|\]$/g, '')
    .trim()
    .toLowerCase()
  if (!ALLOWED_STATIC_TYPES.has(typeName)) {
    forbid(`Static type invocation blocked in read-only mode: ${target.text}::${methodName}()`)
  }
}

function validateInvocation(node: Node): void {
  const firstChild = node.namedChildren[0]
  if (isCollectionPipelineInvocation(firstChild)) {
    return
  }
  const memberNode = node.namedChildren.find((child) => child.type === 'member_name')
  const simpleName = memberNode?.namedChildren.find((child) => child.type === 'simple_name')
  const methodName = simpleName?.text.trim().toLowerCase()
  if (!methodName || !ALLOWED_PURE_METHODS.has(methodName)) {
    forbid(`Method invocation blocked in read-only mode: .${memberNode?.text ?? '(dynamic)'}()`)
  }
  if (firstChild) {
    validateStaticType(firstChild, methodName)
  }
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

const MODULE_NAME_PATTERN = /^[a-z0-9._-]+$/i
const MODULE_FILE_EXTENSION = /\.(?:psm1|psd1|ps1|dll|cdxml)$/i
const ALLOWED_IMPORT_MODULE_PARAMS = new Set(['-name', '-erroraction', '-ea', '-verbose'])

function validateImportModule(args: readonly string[]): void {
  let seenName = false
  for (let i = 0; i < args.length; i += 1) {
    const raw = (args[i] ?? '').replace(/^['"]|['"]$/g, '')
    if (raw.startsWith('-')) {
      if (!ALLOWED_IMPORT_MODULE_PARAMS.has(raw.toLowerCase())) {
        forbid(`Import-Module parameter blocked in read-only mode: ${raw}`)
      }
      if (raw.toLowerCase() === '-erroraction' || raw.toLowerCase() === '-ea') {
        i += 1
      }
      continue
    }
    if (!MODULE_NAME_PATTERN.test(raw) || MODULE_FILE_EXTENSION.test(raw)) {
      forbid(`Import-Module path or script module is blocked in read-only mode: ${raw}`)
    }
    seenName = true
  }
  if (!seenName) {
    forbid('Import-Module requires an explicit module name in read-only mode.')
  }
}

function validateNativeApp(baseName: string, args: readonly string[]): boolean {
  if (ALLOWED_READ_ONLY_APPS.has(baseName)) {
    return true
  }
  if (baseName === 'ipconfig') {
    return args.every((arg) => ALLOWED_IPCONFIG_FLAGS.has(arg.toLowerCase()))
  }
  const firstArg = args[0]?.toLowerCase() ?? ''
  if (baseName === 'sc') {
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
    forbid(`Write or non-read-only PowerShell cmdlet blocked: ${rawName}`)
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
    forbid(
      `ForEach-Object member invocation or non-scriptblock argument is blocked in read-only mode: ${item.text}`
    )
  }
  if (!hasScriptBlock) {
    forbid('ForEach-Object requires a script block ({ ... }) in read-only mode.')
  }
}

function validateCommand(node: Node): void {
  const nameNode = node.childForFieldName('command_name')
  if (nameNode?.type !== 'command_name') {
    forbid('Dynamic or expression-based command names are blocked in read-only mode.')
  }
  if (hasDescendantType(nameNode, 'escape_character')) {
    forbid(`Backtick-escaped command name is blocked: ${nameNode.text}`)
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
  const normalizedExe = lower.replace(/^.*[\\/]/, '').replace(/\.exe$/, '')
  if (validateNativeApp(normalizedExe, args)) {
    return
  }
  forbid(`Command or alias not allowed in read-only mode: ${rawName}`)
}

function validateRedirection(node: Node): void {
  const hasOnlyMerges =
    node.namedChildren.length > 0 &&
    node.namedChildren.every((child) => child.type === 'merging_redirection_operator')
  if (hasOnlyMerges) {
    return
  }
  const target = node.namedChildren.find((child) => child.type === 'redirected_file_name')
  if (target?.text.trim().toLowerCase() === '$null') {
    return
  }
  forbid(`File redirection is not allowed in read-only mode: ${node.text}`)
}

function walkReadOnly(node: Node): void {
  const blockedMessage = BLOCKED_AST_NODES.get(node.type)
  if (blockedMessage) {
    forbid(blockedMessage)
  }
  if (node.type === 'redirection') {
    validateRedirection(node)
  } else if (node.type === 'assignment_expression') {
    validateAssignment(node)
  } else if (node.type === 'invocation_expression') {
    validateInvocation(node)
  } else if (node.type === 'command') {
    validateCommand(node)
  }
  for (const child of node.namedChildren) {
    walkReadOnly(child)
  }
}

export async function validatePowerShellReadOnly(script: string): Promise<string> {
  const cleaned = assertScriptBasics(script)
  const tree = await parsePowerShell(cleaned)
  try {
    if (tree.rootNode.hasError) {
      throw new McpDomainError(
        'VALIDATION',
        'PowerShell script contains a syntax error according to tree-sitter-pwsh.',
        'Fix the PowerShell syntax and retry.'
      )
    }
    walkReadOnly(tree.rootNode)
    return cleaned
  } finally {
    tree.delete()
  }
}

export async function validatePowerShellSyntax(script: string): Promise<string> {
  const cleaned = assertScriptBasics(script)
  const tree = await parsePowerShell(cleaned)
  try {
    if (tree.rootNode.hasError) {
      throw new McpDomainError(
        'VALIDATION',
        'PowerShell script contains a syntax error according to tree-sitter-pwsh.',
        'Fix the PowerShell syntax and retry.'
      )
    }
    return cleaned
  } finally {
    tree.delete()
  }
}
