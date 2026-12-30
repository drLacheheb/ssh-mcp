import {
  ALLOWED_DOCKER_GROUP_SUBCOMMANDS,
  ALLOWED_DOCKER_SUBCOMMANDS,
  ALLOWED_GIT_SUBCOMMANDS,
  ALLOWED_SYSTEMCTL_SUBCOMMANDS,
  ALLOWED_TAILSCALE_SUBCOMMANDS,
  BLOCKED_CURL_FLAGS,
  BLOCKED_FIND_FLAGS,
  BLOCKED_IP_VERBS,
  BLOCKED_JOURNALCTL_FLAGS
} from './policy'

type CommandChecker = (args: readonly string[]) => boolean

const APT_READ_SUBCOMMANDS = new Set(['list', 'show', 'policy', 'search'])
const APT_CACHE_READ_SUBCOMMANDS = new Set([
  'show',
  'policy',
  'search',
  'depends',
  'rdepends',
  'madison'
])

function flagName(arg: string): string {
  const eq = arg.indexOf('=')
  return eq >= 0 ? arg.slice(0, eq) : arg
}

function firstPositional(args: readonly string[], start = 0): { value: string; index: number } {
  for (let i = start; i < args.length; i += 1) {
    const token = args[i] ?? ''
    if (!token.startsWith('-')) {
      return { value: token.toLowerCase(), index: i }
    }
  }
  return { value: '', index: -1 }
}

function checkDocker(args: readonly string[]): boolean {
  const first = firstPositional(args)
  if (!first.value) {
    return false
  }
  if (ALLOWED_DOCKER_SUBCOMMANDS.has(first.value)) {
    return true
  }
  const group = ALLOWED_DOCKER_GROUP_SUBCOMMANDS.get(first.value)
  if (!group) {
    return false
  }
  const second = firstPositional(args, first.index + 1)
  return second.value.length > 0 && group.has(second.value)
}

function checkCurl(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? ''
    const flag = flagName(token)
    if (BLOCKED_CURL_FLAGS.has(flag)) {
      return false
    }
    if (flag === '-X' || flag === '--request') {
      const rawMethod = token.includes('=')
        ? token.slice(token.indexOf('=') + 1)
        : (args[i + 1] ?? '')
      const method = rawMethod.toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') {
        return false
      }
    }
  }
  return true
}

function checkSed(args: readonly string[]): boolean {
  for (const arg of args) {
    const flag = flagName(arg)
    if (
      flag === '-i' ||
      flag === '--in-place' ||
      flag.startsWith('-i') ||
      flag === '-f' ||
      flag === '--file'
    ) {
      return false
    }
    if (/(?:^|[;\s])w\s+\S|\/[a-z]*e(?:\s|$|;)/i.test(arg)) {
      return false
    }
  }
  return true
}

function checkAwk(args: readonly string[]): boolean {
  for (const arg of args) {
    const flag = flagName(arg)
    if (flag === '-i' || flag === '--include' || flag === '-f' || flag === '--file') {
      return false
    }
    if (/\bsystem\s*\(|\bgetline\b|[>|]/i.test(arg)) {
      return false
    }
  }
  return true
}

function checkGit(args: readonly string[]): boolean {
  const sub = firstPositional(args)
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

function checkTailscale(args: readonly string[]): boolean {
  const sub = firstPositional(args)
  if (ALLOWED_TAILSCALE_SUBCOMMANDS.has(sub.value)) {
    return true
  }
  return sub.value === 'debug' && firstPositional(args, sub.index + 1).value === 'prefs'
}

function checkIptables(args: readonly string[]): boolean {
  const hasList = args.some(
    (a) => a === '-L' || a === '--list' || a === '-S' || a === '--list-rules'
  )
  const hasMutate = args.some((a) => /^-(A|I|D|R|F|P|X|N|Z)/.test(a))
  return hasList && !hasMutate
}

const RESTRICTED_COMMAND_CHECKERS: Readonly<Record<string, CommandChecker>> = {
  find: (args) => !args.some((a) => BLOCKED_FIND_FLAGS.has(flagName(a))),
  journalctl: (args) => !args.some((a) => BLOCKED_JOURNALCTL_FLAGS.has(flagName(a))),
  systemctl: (args) => ALLOWED_SYSTEMCTL_SUBCOMMANDS.has(firstPositional(args).value),
  docker: checkDocker,
  'docker-compose': (args) =>
    ALLOWED_DOCKER_GROUP_SUBCOMMANDS.get('compose')?.has(firstPositional(args).value) ?? false,
  curl: checkCurl,
  sed: checkSed,
  awk: checkAwk,
  gawk: checkAwk,
  mawk: checkAwk,
  git: checkGit,
  tailscale: checkTailscale,
  ip: (args) => args.length > 0 && !args.some((a) => BLOCKED_IP_VERBS.has(a.toLowerCase())),
  sysctl: (args) => !args.some((a) => /^-(w|p|f)|^--(write|load|system)|=/.test(a)),
  ufw: (args) => firstPositional(args).value === 'status',
  nft: (args) => firstPositional(args).value === 'list',
  iptables: checkIptables,
  ip6tables: checkIptables,
  dpkg: (args) =>
    args.some((a) => /^-(l|s|L|S|W)$|^--(list|status|listfiles|search|show)$/.test(a)),
  'dpkg-query': (args) =>
    args.some((a) => /^-(l|s|L|S|W)$|^--(list|status|listfiles|search|show)$/.test(a)),
  apt: (args) => APT_READ_SUBCOMMANDS.has(firstPositional(args).value),
  'apt-cache': (args) => APT_CACHE_READ_SUBCOMMANDS.has(firstPositional(args).value),
  ping: (args) => args.some((a) => a === '-c' || a.startsWith('-c')),
  ping6: (args) => args.some((a) => a === '-c' || a.startsWith('-c')),
  nc: (args) => args.some((a) => a === '-z' || /^-[a-z]*z[a-z]*$/.test(a)),
  ncat: (args) => args.some((a) => a === '-z' || /^-[a-z]*z[a-z]*$/.test(a)),
  top: (args) =>
    args.some((a) => a === '-b' || /^-[a-z]*b/.test(a)) &&
    args.some((a) => a === '-n' || a.startsWith('-n')),
  mount: (args) => args.length === 0,
  command: (args) => args.some((a) => a === '-v' || a === '-V')
}

export function isAllowedRestrictedCommand(cmd: string, args: readonly string[]): boolean {
  const checker = RESTRICTED_COMMAND_CHECKERS[cmd]
  return checker ? checker(args) : false
}
