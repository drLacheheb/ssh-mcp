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
const TIMEDATECTL_READ_SUBS = new Set([
  'status',
  'show',
  'timesync-status',
  'show-timesync',
  'list-timezones'
])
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
const SYSTEMCTL_VALUE_FLAGS = new Set(['-H', '--host', '-M', '--machine', '--root'])
const XXD_VALUE_FLAGS = new Set(['-c', '-g', '-l', '-s', '-o', '-n'])

function flagName(arg: string): string {
  const eq = arg.indexOf('=')
  return eq >= 0 ? arg.slice(0, eq) : arg
}

function hasFollowFlag(args: readonly string[]): boolean {
  return args.some(
    (arg) => arg === '--follow' || arg.startsWith('--follow=') || /^-[a-zA-Z]*[fF]/.test(arg)
  )
}

function firstPositional(
  args: readonly string[],
  start = 0,
  valueFlags?: ReadonlySet<string>
): { value: string; index: number } {
  for (let i = start; i < args.length; i += 1) {
    const token = args[i] ?? ''
    if (!token.startsWith('-')) {
      return { value: token.toLowerCase(), index: i }
    }
    if (!token.includes('=') && valueFlags?.has(token)) {
      i += 1
    }
  }
  return { value: '', index: -1 }
}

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

function checkXxd(args: readonly string[]): boolean {
  let positionals = 0
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? ''
    if (token.startsWith('-')) {
      if (!token.includes('=') && XXD_VALUE_FLAGS.has(token)) {
        i += 1
      }
      continue
    }
    positionals += 1
    if (positionals > 1) {
      return false
    }
  }
  return true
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

function checkJournalctl(args: readonly string[]): boolean {
  return !args.some((a) => BLOCKED_JOURNALCTL_FLAGS.has(flagName(a)) || /^-[a-zA-Z]*f/.test(a))
}

function checkDmesg(args: readonly string[]): boolean {
  return !args.some(
    (a) => flagName(a) === '--clear' || flagName(a) === '--read-clear' || /^-[a-zA-Z]*[cC]/.test(a)
  )
}

function checkSort(args: readonly string[]): boolean {
  return !args.some(
    (a) => flagName(a) === '-o' || flagName(a) === '--output' || /^-[a-zA-Z]*o/.test(a)
  )
}

function checkCrontab(args: readonly string[]): boolean {
  return args.includes('-l') && !args.some((a) => /^-[a-zA-Z]*[eri]/.test(a))
}

const RESTRICTED_COMMAND_CHECKERS: Readonly<Record<string, CommandChecker>> = {
  env: (args) => args.length === 0,
  sort: checkSort,
  xxd: checkXxd,
  dmesg: checkDmesg,
  hostnamectl: (args) => {
    const sub = firstPositional(args).value
    return sub === '' || sub === 'status' || sub === 'hostname'
  },
  timedatectl: (args) => {
    const sub = firstPositional(args).value
    return sub === '' || TIMEDATECTL_READ_SUBS.has(sub)
  },
  tail: (args) => !hasFollowFlag(args),
  find: (args) => !args.some((a) => BLOCKED_FIND_FLAGS.has(flagName(a))),
  journalctl: checkJournalctl,
  systemctl: (args) =>
    ALLOWED_SYSTEMCTL_SUBCOMMANDS.has(firstPositional(args, 0, SYSTEMCTL_VALUE_FLAGS).value),
  docker: checkDocker,
  'docker-compose': checkDockerCompose,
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
  crontab: checkCrontab,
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
