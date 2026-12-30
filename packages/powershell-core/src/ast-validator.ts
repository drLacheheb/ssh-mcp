import { McpDomainError } from '@ssh-mcp/mcp-kit/errors'
import type { Node } from 'web-tree-sitter'

import { forbidPowerShell, hasDescendantType, validatePowerShellCommand } from './command-checks'
import { parsePowerShell } from './parser'
import { ALLOWED_PURE_METHODS, ALLOWED_STATIC_TYPES, BLOCKED_AST_NODES } from './policy'

export const MAX_SCRIPT_CHARS = 8_000

const MUTATING_UNARY_NODES = new Set([
  'pre_increment_expression',
  'post_increment_expression',
  'pre_decrement_expression',
  'post_decrement_expression'
])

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

function validateTargetVariable(target: Node): void {
  const hasDisallowedTarget =
    hasDescendantType(target, 'member_access') || hasDescendantType(target, 'element_access')
  if (hasDisallowedTarget) {
    forbidPowerShell(`Mutating property or index assignment is blocked: ${target.text}`)
  }
  const trimmed = target.text.trim()
  if (!trimmed.startsWith('$') || trimmed.includes(':')) {
    forbidPowerShell(`Scoped or drive variable assignment is blocked: ${trimmed}`)
  }
}

function validateAssignment(node: Node): void {
  const left = node.namedChildren.find((child) => child.type === 'left_assignment_expression')
  if (!left) {
    forbidPowerShell('Unsupported assignment expression in read-only mode.')
  }
  validateTargetVariable(left)
}

function validateUnaryMutation(node: Node): void {
  const target = node.namedChildren[0]
  if (!target) {
    forbidPowerShell(`Unsupported increment/decrement expression in read-only mode: ${node.text}`)
  }
  validateTargetVariable(target)
}

function validateCollectionPipelineInvocation(node: Node): void {
  const argList = node.namedChildren.find((child) => child.type === 'argument_list')
  const exprList = argList?.childForFieldName('argument_expression_list')
  const args = exprList?.namedChildren ?? []
  const firstArg = args[0]
  if (!firstArg || !hasDescendantType(firstArg, 'script_block_expression')) {
    forbidPowerShell(
      `Collection pipeline invocation requires a script block ({ ... }): ${node.text}`
    )
  }
  if (node.type === 'invocation_foreach_expression' && args.length > 1) {
    forbidPowerShell(
      `.ForEach() accepts only a single script block argument in read-only mode: ${node.text}`
    )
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
    forbidPowerShell(
      `Static type invocation blocked in read-only mode: ${target.text}::${methodName}()`
    )
  }
}

function validateInvocation(node: Node): void {
  const firstChild = node.namedChildren[0]
  if (firstChild && isCollectionPipelineInvocation(firstChild)) {
    validateCollectionPipelineInvocation(firstChild)
    return
  }
  const memberNode = node.namedChildren.find((child) => child.type === 'member_name')
  const simpleName = memberNode?.namedChildren.find((child) => child.type === 'simple_name')
  const methodName = simpleName?.text.trim().toLowerCase()
  if (!methodName || !ALLOWED_PURE_METHODS.has(methodName)) {
    forbidPowerShell(
      `Method invocation blocked in read-only mode: .${memberNode?.text ?? '(dynamic)'}()`
    )
  }
  if (firstChild) {
    validateStaticType(firstChild, methodName)
  }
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
  forbidPowerShell(`File redirection is not allowed in read-only mode: ${node.text}`)
}

function walkReadOnly(node: Node): void {
  const blockedMessage = BLOCKED_AST_NODES.get(node.type)
  if (blockedMessage) {
    forbidPowerShell(blockedMessage)
  }
  if (node.type === 'redirection') {
    validateRedirection(node)
  } else if (node.type === 'assignment_expression') {
    validateAssignment(node)
  } else if (MUTATING_UNARY_NODES.has(node.type)) {
    validateUnaryMutation(node)
  } else if (node.type === 'invocation_expression') {
    validateInvocation(node)
  } else if (node.type === 'command') {
    validatePowerShellCommand(node)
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
