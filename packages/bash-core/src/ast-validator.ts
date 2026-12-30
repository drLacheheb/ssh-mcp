import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Node } from 'web-tree-sitter'

import { isAllowedRestrictedCommand } from './command-checks'
import { parseBash } from './parser'
import { ALLOWED_READ_ONLY_COMMANDS, BLOCKED_AST_NODES, BLOCKED_ENV_ASSIGNMENTS } from './policy'

export const MAX_SCRIPT_CHARS = 8_000

const RECOVERY_HINT =
  'Use read-only Linux inspection commands or use ssh_run_write with confirm=true for state-changing commands.'
const STREAMING_COMMANDS: ReadonlySet<string> = new Set([
  'tail',
  'journalctl',
  'docker',
  'docker-compose',
  'ping',
  'ping6',
  'top'
])
const STREAMING_HINT =
  'Non-interactive SSH blocks streaming or mutating flags (-f/--follow, ping without -c, top without -bn, docker stats without --no-stream). Use bounded flags (-n, --tail, --no-stream, -c) or ssh_run_write with confirm=true.'

function forbid(reason: string, hint = RECOVERY_HINT): never {
  throw new McpDomainError('FORBIDDEN', reason, hint)
}

function assertScriptBasics(script: string): string {
  const trimmed = script.trim()
  if (trimmed.length === 0) {
    throw new McpDomainError('VALIDATION', 'Bash script must not be empty.')
  }
  if (trimmed.includes('\0')) {
    throw new McpDomainError('VALIDATION', 'Bash script must not contain null bytes.')
  }
  if (trimmed.length > MAX_SCRIPT_CHARS) {
    throw new McpDomainError(
      'VALIDATION',
      `Bash script exceeds maximum length (${String(MAX_SCRIPT_CHARS)} chars).`
    )
  }
  return trimmed
}

function unquoteBashNode(node: Node): string {
  if (node.type === 'raw_string') {
    return node.text.slice(1, -1)
  }
  if (node.type === 'string') {
    return node.text.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
  }
  if (node.type === 'ansi_c_string') {
    return node.text.slice(2, -1)
  }
  if (node.type === 'concatenation' || node.type === 'command_name') {
    return node.children.map(unquoteBashNode).join('')
  }
  if (node.type === 'word') {
    return node.text.replace(/\\(.)/g, '$1')
  }
  return node.text
}

function hasDynamicNode(node: Node): boolean {
  if (
    node.type === 'simple_expansion' ||
    node.type === 'expansion' ||
    node.type === 'command_substitution'
  ) {
    return true
  }
  return node.namedChildren.some((child) => hasDynamicNode(child))
}

const FD_DUP_OPS: ReadonlySet<string> = new Set(['>&', '<&'])
const DEV_NULL_OPS: ReadonlySet<string> = new Set(['>', '>>', '&>', '&>>'])

function validateFileRedirect(node: Node): void {
  const destNode = node.childForFieldName('destination')
  const dest = destNode ? unquoteBashNode(destNode).trim() : ''
  const operator = node.children.find((child) => !child.isNamed)?.text ?? ''
  if (operator === '<') {
    return
  }
  if (FD_DUP_OPS.has(operator) && /^[0-9]+$/.test(dest)) {
    return
  }
  if (DEV_NULL_OPS.has(operator) && dest === '/dev/null') {
    return
  }
  forbid(`File redirection is blocked in read-only mode: ${node.text}`)
}

function validateVariableAssignment(node: Node): void {
  const nameNode = node.childForFieldName('name')
  const name = nameNode?.text.trim() ?? ''
  if (BLOCKED_ENV_ASSIGNMENTS.has(name)) {
    forbid(`Modifying environment variable "${name}" is blocked in read-only mode.`)
  }
}

function extractCommandArgs(commandNode: Node): readonly string[] {
  const args: string[] = []
  let seenName = false
  for (const child of commandNode.namedChildren) {
    if (child.type === 'command_name') {
      seenName = true
      continue
    }
    if (!seenName) {
      continue
    }
    if (
      child.type === 'file_redirect' ||
      child.type === 'heredoc_redirect' ||
      child.type === 'herestring_redirect'
    ) {
      continue
    }
    args.push(unquoteBashNode(child))
  }
  return args
}

function validateCommand(node: Node): void {
  const nameNode = node.childForFieldName('name')
  if (nameNode?.type !== 'command_name' || hasDynamicNode(nameNode)) {
    forbid('Dynamic or expansion-based command names are blocked in read-only mode.')
  }
  if (nameNode.text.includes('\\')) {
    forbid(`Backslash-escaped command name is blocked: ${nameNode.text}`)
  }
  const rawName = unquoteBashNode(nameNode).trim()
  const baseName = rawName.replace(/^.*\//, '').toLowerCase()
  if (baseName === 'sudo') {
    forbid(
      'Inline sudo inside the script is blocked in read-only mode.',
      'Remove sudo from the script and pass sudo=true to ssh_run_readonly instead.'
    )
  }
  if (ALLOWED_READ_ONLY_COMMANDS.has(baseName)) {
    return
  }
  const args = extractCommandArgs(node)
  if (isAllowedRestrictedCommand(baseName, args)) {
    return
  }
  const hint = STREAMING_COMMANDS.has(baseName) ? STREAMING_HINT : RECOVERY_HINT
  forbid(`Command or flags not allowed in read-only mode: ${rawName}`, hint)
}

function rejectInlineSudo(node: Node): void {
  if (node.type === 'command') {
    const nameNode = node.childForFieldName('name')
    const rawName = nameNode?.type === 'command_name' ? unquoteBashNode(nameNode).trim() : ''
    const baseName = rawName.replace(/^.*\//, '').toLowerCase()
    if (baseName === 'sudo') {
      forbid(
        'Inline sudo inside the script is not supported over non-interactive SSH.',
        'Remove sudo from the script and pass sudo=true to ssh_run_write instead.'
      )
    }
  }
  for (const child of node.namedChildren) {
    rejectInlineSudo(child)
  }
}

function walkReadOnly(node: Node): void {
  const blocked = BLOCKED_AST_NODES.get(node.type)
  if (blocked) {
    forbid(blocked)
  }
  if (node.type === 'file_redirect') {
    validateFileRedirect(node)
  } else if (node.type === 'variable_assignment') {
    validateVariableAssignment(node)
  } else if (node.type === 'command') {
    validateCommand(node)
  }
  for (const child of node.namedChildren) {
    walkReadOnly(child)
  }
}

export async function validateBashReadOnly(script: string): Promise<string> {
  const cleaned = assertScriptBasics(script)
  const tree = await parseBash(cleaned)
  try {
    if (tree.rootNode.hasError) {
      throw new McpDomainError(
        'VALIDATION',
        'Bash script contains a syntax error according to tree-sitter-bash.',
        'Fix the Bash syntax and retry.'
      )
    }
    walkReadOnly(tree.rootNode)
    return cleaned
  } finally {
    tree.delete()
  }
}

export async function validateBashSyntax(script: string): Promise<string> {
  const cleaned = assertScriptBasics(script)
  const tree = await parseBash(cleaned)
  try {
    if (tree.rootNode.hasError) {
      throw new McpDomainError(
        'VALIDATION',
        'Bash script contains a syntax error according to tree-sitter-bash.',
        'Fix the Bash syntax and retry.'
      )
    }
    rejectInlineSudo(tree.rootNode)
    return cleaned
  } finally {
    tree.delete()
  }
}
