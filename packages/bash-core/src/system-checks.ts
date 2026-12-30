import {
  ALLOWED_SYSTEMCTL_SUBCOMMANDS,
  ALLOWED_TAILSCALE_SUBCOMMANDS,
  BLOCKED_FIND_FLAGS,
  BLOCKED_IP_VERBS,
  BLOCKED_JOURNALCTL_FLAGS
} from './policy'

export type CommandChecker = (args: readonly string[]) => boolean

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
const ROUTE_MUTATE_VERBS = new Set(['add', 'del', 'delete', 'flush'])
const SYSTEMCTL_VALUE_FLAGS = new Set(['-H', '--host', '-M', '--machine', '--root'])
const XXD_VALUE_FLAGS = new Set(['-c', '-g', '-l', '-s', '-o', '-n'])
const UNIQ_VALUE_FLAGS = new Set([
  '-f',
  '-s',
  '-w',
  '--skip-fields',
  '--skip-chars',
  '--check-chars'
])
const STAT_VALUE_FLAGS = new Set(['-f', '-s', '-e', '-p', '-P', '-I', '-j', '-S'])
const NUMERIC_ARG_PATTERN = /^\d+(?:\.\d+)?$/
const DPKG_READ_FLAGS = new Set([
  '-l',
  '-s',
  '-L',
  '-S',
  '-W',
  '--list',
  '--status',
  '--listfiles',
  '--search',
  '--show'
])
const DPKG_ALLOWED_FLAGS = new Set([
  ...DPKG_READ_FLAGS,
  '-f',
  '--showformat',
  '--no-pager',
  '--admindir'
])
const IPTABLES_MUTATE_LONG = new Set([
  '--append',
  '--insert',
  '--delete',
  '--replace',
  '--flush',
  '--policy',
  '--delete-chain',
  '--new-chain',
  '--zero',
  '--rename-chain',
  '--check'
])
const NC_BLOCKED_LONG = new Set([
  '--exec',
  '--sh-exec',
  '--lua-exec',
  '--listen',
  '--output',
  '--append-output'
])

export function flagName(arg: string): string {
  const eq = arg.indexOf('=')
  return eq >= 0 ? arg.slice(0, eq) : arg
}

export function hasFollowFlag(args: readonly string[]): boolean {
  return args.some(
    (arg) => arg === '--follow' || arg.startsWith('--follow=') || /^-[a-zA-Z]*[fF]/.test(arg)
  )
}

export function firstPositional(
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

function hasAtMostOnePositional(args: readonly string[], valueFlags: ReadonlySet<string>): boolean {
  let positionals = 0
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? ''
    if (token.startsWith('-')) {
      if (!token.includes('=') && valueFlags.has(token)) {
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

function checkDate(args: readonly string[]): boolean {
  return !args.some((arg) => {
    const flag = flagName(arg)
    if (flag === '-s' || flag === '--set') {
      return true
    }
    const isShortFlag =
      /^-[a-zA-Z]+$/.test(flag) &&
      !flag.startsWith('-I') &&
      !flag.startsWith('-d') &&
      !flag.startsWith('-r') &&
      !flag.startsWith('-f')
    return isShortFlag && flag.includes('s')
  })
}

function checkHostname(args: readonly string[]): boolean {
  return args.every((arg) => {
    const flag = flagName(arg)
    return arg.startsWith('-') && flag !== '-F' && flag !== '--file' && !/^-[a-zA-Z]*F/.test(flag)
  })
}

function checkIptables(args: readonly string[]): boolean {
  const hasList = args.some(
    (a) => a === '-L' || a === '--list' || a === '-S' || a === '--list-rules'
  )
  const hasMutate = args.some(
    (a) => /^-(A|I|D|R|F|P|X|N|Z|E)/.test(a) || IPTABLES_MUTATE_LONG.has(flagName(a))
  )
  return hasList && !hasMutate
}

function isPlainUsername(value: string | undefined): boolean {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('-')
}

function checkCrontab(args: readonly string[]): boolean {
  if (args.length === 1) {
    return args[0] === '-l'
  }
  if (args.length !== 3) {
    return false
  }
  const [a, b, c] = args
  if (a === '-u' && c === '-l') {
    return isPlainUsername(b)
  }
  return a === '-l' && b === '-u' && isPlainUsername(c)
}

function checkDpkg(args: readonly string[]): boolean {
  const hasReadFlag = args.some((a) => DPKG_READ_FLAGS.has(flagName(a)))
  const allFlagsSafe = args
    .filter((a) => a.startsWith('-'))
    .every((a) => DPKG_ALLOWED_FLAGS.has(flagName(a)))
  return hasReadFlag && allFlagsSafe
}

function checkNc(args: readonly string[]): boolean {
  const hasScanFlag = args.some((a) => a === '-z' || /^-[a-zA-Z]*z[a-zA-Z]*$/.test(a))
  const hasDangerousFlag = args.some((a) => {
    const flag = flagName(a)
    if (NC_BLOCKED_LONG.has(flag)) {
      return true
    }
    return a.startsWith('-') && !a.startsWith('--') && /^-[a-zA-Z]*[eclo]/.test(flag)
  })
  return hasScanFlag && !hasDangerousFlag
}

function hasBoundedInterval(args: readonly string[]): boolean {
  let numericCount = 0
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? ''
    if (token.startsWith('-')) {
      if (!token.includes('=') && STAT_VALUE_FLAGS.has(token)) {
        i += 1
      }
      continue
    }
    if (NUMERIC_ARG_PATTERN.test(token)) {
      numericCount += 1
    }
  }
  return numericCount !== 1
}

function checkCommandBuiltin(args: readonly string[]): boolean {
  return (
    args.length >= 2 &&
    (args[0] === '-v' || args[0] === '-V') &&
    args.slice(1).every((a) => !a.startsWith('-'))
  )
}

function checkTailscale(args: readonly string[]): boolean {
  const sub = firstPositional(args)
  if (ALLOWED_TAILSCALE_SUBCOMMANDS.has(sub.value)) {
    return true
  }
  return sub.value === 'debug' && firstPositional(args, sub.index + 1).value === 'prefs'
}

export const SYSTEM_COMMAND_CHECKERS: Readonly<Record<string, CommandChecker>> = {
  env: (args) => args.length === 0,
  printf: (args) => !args.some((a) => flagName(a) === '-v' || /^-[a-zA-Z]*v/.test(flagName(a))),
  blkid: (args) =>
    !args.some((a) => flagName(a) === '-w' || flagName(a) === '--write' || /^-[a-zA-Z]*w/.test(a)),
  vmstat: hasBoundedInterval,
  iostat: hasBoundedInterval,
  mpstat: hasBoundedInterval,
  sar: (args) =>
    !args.some((a) => flagName(a) === '-o' || /^-[a-zA-Z]*o/.test(a)) && hasBoundedInterval(args),
  sort: (args) =>
    !args.some((a) => flagName(a) === '-o' || flagName(a) === '--output' || /^-[a-zA-Z]*o/.test(a)),
  tree: (args) => !args.some((a) => flagName(a) === '-o' || /^-[a-zA-Z]*o/.test(a)),
  rg: (args) => !args.some((a) => flagName(a) === '--pre' || flagName(a) === '--pre-glob'),
  arp: (args) =>
    !args.some(
      (a) =>
        flagName(a) === '--delete' ||
        flagName(a) === '--set' ||
        flagName(a) === '--file' ||
        /^-[a-zA-Z]*[dsf]/.test(a)
    ),
  route: (args) => !args.some((a) => ROUTE_MUTATE_VERBS.has(a.toLowerCase())),
  hostname: checkHostname,
  date: checkDate,
  xxd: (args) => hasAtMostOnePositional(args, XXD_VALUE_FLAGS),
  uniq: (args) => hasAtMostOnePositional(args, UNIQ_VALUE_FLAGS),
  dmesg: (args) =>
    !args.some(
      (a) =>
        flagName(a) === '--clear' || flagName(a) === '--read-clear' || /^-[a-zA-Z]*[cC]/.test(a)
    ),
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
  journalctl: (args) =>
    !args.some((a) => BLOCKED_JOURNALCTL_FLAGS.has(flagName(a)) || /^-[a-zA-Z]*f/.test(a)),
  systemctl: (args) =>
    ALLOWED_SYSTEMCTL_SUBCOMMANDS.has(firstPositional(args, 0, SYSTEMCTL_VALUE_FLAGS).value),
  tailscale: checkTailscale,
  ip: (args) => args.length > 0 && !args.some((a) => BLOCKED_IP_VERBS.has(a.toLowerCase())),
  sysctl: (args) => !args.some((a) => /^-(w|p|f)|^--(write|load|system)|=/.test(a)),
  ufw: (args) => firstPositional(args).value === 'status',
  nft: (args) => firstPositional(args).value === 'list',
  iptables: checkIptables,
  ip6tables: checkIptables,
  crontab: checkCrontab,
  dpkg: checkDpkg,
  'dpkg-query': checkDpkg,
  apt: (args) => APT_READ_SUBCOMMANDS.has(firstPositional(args).value),
  'apt-cache': (args) => APT_CACHE_READ_SUBCOMMANDS.has(firstPositional(args).value),
  ping: (args) => args.some((a) => a === '-c' || a.startsWith('-c')),
  ping6: (args) => args.some((a) => a === '-c' || a.startsWith('-c')),
  nc: checkNc,
  ncat: checkNc,
  top: (args) =>
    args.some((a) => a === '-b' || /^-[a-z]*b/.test(a)) &&
    args.some((a) => a === '-n' || a.startsWith('-n')),
  mount: (args) => args.length === 0,
  command: checkCommandBuiltin
}
