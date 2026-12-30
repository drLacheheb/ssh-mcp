import { ALLOWED_GIT_SUBCOMMANDS } from './policy'
import { firstPositional, flagName } from './system-checks'

const GIT_VALUE_FLAGS = new Set(['-C', '--git-dir', '--work-tree', '--namespace'])
const GIT_BLOCKED_FLAGS = new Set([
  '-c',
  '--config-env',
  '--output',
  '--ext-diff',
  '--exec',
  '--upload-pack'
])
const GIT_BRANCH_VALUE_FLAGS = new Set([
  '--contains',
  '--no-contains',
  '--merged',
  '--no-merged',
  '--points-at',
  '--format',
  '--sort'
])
const GIT_BRANCH_MUTATE =
  /^-(d|D|m|M|c|C|f|u|t)|^--(delete|move|copy|force|set-upstream|unset-upstream|track|no-track|edit-description|create-reflog)/
const GIT_TAG_MUTATE = /^-(d|a|s|u|f|m|F)|^--(delete|annotate|sign|local-user|force|message|file)/

function isReadOnlyGitBranch(rest: readonly string[]): boolean {
  if (rest.some((a) => GIT_BRANCH_MUTATE.test(a))) {
    return false
  }
  if (rest.length === 0 || rest.some((a) => a === '-l' || a === '--list')) {
    return true
  }
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i] ?? ''
    if (!token.startsWith('-')) {
      return false
    }
    if (!token.includes('=') && GIT_BRANCH_VALUE_FLAGS.has(token)) {
      i += 1
    }
  }
  return true
}

function isBlockedGitFlag(arg: string): boolean {
  return GIT_BLOCKED_FLAGS.has(flagName(arg)) || (arg.startsWith('-c') && !arg.startsWith('--'))
}

export function checkGit(args: readonly string[]): boolean {
  if (args.some(isBlockedGitFlag)) {
    return false
  }
  const sub = firstPositional(args, 0, GIT_VALUE_FLAGS)
  if (ALLOWED_GIT_SUBCOMMANDS.has(sub.value)) {
    return true
  }
  const rest = args.slice(sub.index + 1)
  if (sub.value === 'branch') {
    return isReadOnlyGitBranch(rest)
  }
  if (sub.value === 'tag') {
    return (
      !rest.some((a) => GIT_TAG_MUTATE.test(a)) &&
      (rest.length === 0 || rest.some((a) => a === '-l' || a === '--list'))
    )
  }
  if (sub.value === 'remote') {
    return rest.length === 0 || rest.every((a) => a === '-v' || a === '--verbose' || a === 'show')
  }
  return false
}
