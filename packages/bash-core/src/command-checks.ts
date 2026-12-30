import {
  ALLOWED_DOCKER_GROUP_SUBCOMMANDS,
  ALLOWED_DOCKER_SUBCOMMANDS,
  ALLOWED_GIT_SUBCOMMANDS,
  BLOCKED_CURL_FLAGS
} from './policy'
import {
  type CommandChecker,
  firstPositional,
  flagName,
  hasFollowFlag,
  SYSTEM_COMMAND_CHECKERS
} from './system-checks'

const DOCKER_VALUE_FLAGS = new Set(['-H', '--host', '--context', '-c', '--config', '-l'])
const COMPOSE_VALUE_FLAGS = new Set([
  '-f',
  '--file',
  '-p',
  '--project-name',
  '--project-directory',
  '--profile',
  '--env-file'
])
const GIT_VALUE_FLAGS = new Set(['-C', '--git-dir', '--work-tree', '--namespace'])
const GIT_BLOCKED_FLAGS = new Set([
  '-c',
  '--config-env',
  '--output',
  '--ext-diff',
  '--exec',
  '--upload-pack'
])
const SED_SUB_EXEC_OR_WRITE =
  /(?:^|[;\s])s([^\s\\])(?:\\.|(?!\1).)*\1(?:\\.|(?!\1).)*\1[a-zA-Z0-9]*[ew]/
const SED_CMD_EXEC_OR_WRITE =
  /(?:^|[;\s])(?:\d+|\$|\/[^/]*\/)?(?:,(?:\d+|\$|\/[^/]*\/))?\s*(?:e(?:\s|$|;)|w\s*\S)/
const AWK_UNSAFE_PATTERN = /\bsystem\s*\(|\bgetline\b|@load\b|@include\b|>>|(?<!\|)\|(?!\|)/i
const AWK_PRINT_REDIRECT = /\b(?:print|printf)\b[^;}\n]*>/i

function isNonStreamingDockerSub(sub: string, rest: readonly string[]): boolean {
  if (sub === 'logs') {
    return !hasFollowFlag(rest)
  }
  if (sub === 'stats') {
    return rest.includes('--no-stream')
  }
  return true
}

function checkDocker(args: readonly string[]): boolean {
  const first = firstPositional(args, 0, DOCKER_VALUE_FLAGS)
  if (!first.value) {
    return false
  }
  if (ALLOWED_DOCKER_SUBCOMMANDS.has(first.value)) {
    return isNonStreamingDockerSub(first.value, args.slice(first.index + 1))
  }
  const group = ALLOWED_DOCKER_GROUP_SUBCOMMANDS.get(first.value)
  if (!group) {
    return false
  }
  const groupFlags = first.value === 'compose' ? COMPOSE_VALUE_FLAGS : undefined
  const second = firstPositional(args, first.index + 1, groupFlags)
  if (second.value.length === 0 || !group.has(second.value)) {
    return false
  }
  return isNonStreamingDockerSub(second.value, args.slice(second.index + 1))
}

function checkDockerCompose(args: readonly string[]): boolean {
  const sub = firstPositional(args, 0, COMPOSE_VALUE_FLAGS)
  const allowed = ALLOWED_DOCKER_GROUP_SUBCOMMANDS.get('compose')
  if (!allowed?.has(sub.value)) {
    return false
  }
  return isNonStreamingDockerSub(sub.value, args.slice(sub.index + 1))
}

function extractCurlMethod(args: readonly string[], index: number): string | undefined {
  const token = args[index] ?? ''
  const flag = flagName(token)
  if (token.startsWith('-X') && token.length > 2) {
    return token.slice(2).toUpperCase()
  }
  if (flag === '-X' || flag === '--request') {
    const raw = token.includes('=') ? token.slice(token.indexOf('=') + 1) : (args[index + 1] ?? '')
    return raw.toUpperCase()
  }
  return undefined
}

function checkCurl(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? ''
    const flag = flagName(token)
    if (BLOCKED_CURL_FLAGS.has(flag)) {
      return false
    }
    if (token.startsWith('-') && !token.startsWith('--') && /^-[a-zA-Z]*[dFToOK]/.test(flag)) {
      return false
    }
    const method = extractCurlMethod(args, i)
    if (method !== undefined && method !== 'GET' && method !== 'HEAD') {
      return false
    }
  }
  return true
}

function readInlineOrNext(
  args: readonly string[],
  index: number
): { readonly value: string; readonly step: number } {
  const token = args[index] ?? ''
  const eq = token.indexOf('=')
  if (eq >= 0) {
    return { value: token.slice(eq + 1), step: 0 }
  }
  return { value: args[index + 1] ?? '', step: 1 }
}

function collectProgramScripts(
  args: readonly string[],
  exprFlags: ReadonlySet<string>,
  skipValueFlags: ReadonlySet<string>
): readonly string[] {
  const explicit: string[] = []
  let firstPos: string | undefined
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? ''
    if (exprFlags.has(flagName(token))) {
      const arg = readInlineOrNext(args, i)
      explicit.push(arg.value)
      i += arg.step
      continue
    }
    if (token.startsWith('-')) {
      i += !token.includes('=') && skipValueFlags.has(token) ? 1 : 0
      continue
    }
    firstPos ??= token
  }
  if (explicit.length > 0) {
    return explicit
  }
  return firstPos !== undefined ? [firstPos] : []
}

function isUnsafeSedFlag(arg: string): boolean {
  const flag = flagName(arg)
  if (flag === '--in-place' || flag === '--file') {
    return true
  }
  return arg.startsWith('-') && !arg.startsWith('--') && /^-[a-zA-Z]*[if]/.test(flag)
}

function checkSed(args: readonly string[]): boolean {
  if (args.some(isUnsafeSedFlag)) {
    return false
  }
  const scripts = collectProgramScripts(args, new Set(['-e', '--expression']), new Set())
  return scripts.every(
    (script) => !SED_SUB_EXEC_OR_WRITE.test(script) && !SED_CMD_EXEC_OR_WRITE.test(script)
  )
}

function isUnsafeAwkFlag(arg: string): boolean {
  const flag = flagName(arg)
  if (flag === '--include' || flag === '--file') {
    return true
  }
  return arg.startsWith('-') && !arg.startsWith('--') && /^-[a-zA-Z]*[if]/.test(flag)
}

function checkAwk(args: readonly string[]): boolean {
  if (args.some(isUnsafeAwkFlag)) {
    return false
  }
  const scripts = collectProgramScripts(
    args,
    new Set(['-e', '--source']),
    new Set(['-F', '-v', '--field-separator', '--assign'])
  )
  return scripts.every(
    (script) => !AWK_UNSAFE_PATTERN.test(script) && !AWK_PRINT_REDIRECT.test(script)
  )
}

function checkGit(args: readonly string[]): boolean {
  if (args.some((a) => GIT_BLOCKED_FLAGS.has(flagName(a)))) {
    return false
  }
  const sub = firstPositional(args, 0, GIT_VALUE_FLAGS)
  if (ALLOWED_GIT_SUBCOMMANDS.has(sub.value)) {
    return true
  }
  const rest = args.slice(sub.index + 1)
  if (sub.value === 'branch') {
    return !rest.some((a) => /^-(d|D|m|M|c|C)|^--(delete|move|copy)/.test(a))
  }
  if (sub.value === 'tag') {
    return rest.length === 0 || rest.some((a) => a === '-l' || a === '--list')
  }
  if (sub.value === 'remote') {
    return rest.length === 0 || rest.every((a) => a === '-v' || a === '--verbose' || a === 'show')
  }
  return false
}

const RESTRICTED_COMMAND_CHECKERS: Readonly<Record<string, CommandChecker>> = {
  ...SYSTEM_COMMAND_CHECKERS,
  docker: checkDocker,
  'docker-compose': checkDockerCompose,
  curl: checkCurl,
  sed: checkSed,
  awk: checkAwk,
  gawk: checkAwk,
  mawk: checkAwk,
  git: checkGit
}

export function isAllowedRestrictedCommand(cmd: string, args: readonly string[]): boolean {
  const checker = RESTRICTED_COMMAND_CHECKERS[cmd]
  return checker ? checker(args) : false
}
