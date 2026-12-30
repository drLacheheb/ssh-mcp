import { execFile } from 'node:child_process'
import process from 'node:process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export const REPOSITORY = 'drLacheheb/ssh-mcp'

const MONOREPO_TAG_PATTERN = /^refs\/tags\/v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/
const PER_APP_TAG_PATTERN =
  /^refs\/tags\/([a-z0-9][a-z0-9-]*)@((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/

export interface GitHubReleaseInfo {
  readonly sha: string
  readonly tagName: string
  readonly isDraft?: boolean | undefined
  readonly isPrerelease?: boolean | undefined
  readonly publishedAt: string | null
}

export interface ParsedReleaseTag {
  readonly appName?: string | undefined
  readonly version: string
  readonly tag: string
}

export function parseReleaseTag(ref: string, sha: string): ParsedReleaseTag {
  if (!/^[a-f0-9]{40}$/.test(sha)) {
    throw new Error('Expected a full 40-character Git commit SHA')
  }
  const repoMatch = MONOREPO_TAG_PATTERN.exec(ref)
  if (repoMatch?.[1] && repoMatch[1].length <= 128) {
    return { version: repoMatch[1], tag: `v${repoMatch[1]}` }
  }
  const appMatch = PER_APP_TAG_PATTERN.exec(ref)
  const appName = appMatch?.[1]
  const version = appMatch?.[2]
  if (appName && version && `${appName}@${version}`.length <= 128) {
    return { appName, version, tag: `${appName}@${version}` }
  }
  throw new Error(
    'Only stable vMAJOR.MINOR.PATCH or <package-name>@MAJOR.MINOR.PATCH tags can publish MCP releases'
  )
}

export async function lookupGitHubRelease(
  tag: string,
  repo = REPOSITORY
): Promise<GitHubReleaseInfo> {
  const { stdout } = await execute('gh', [
    'release',
    'view',
    tag,
    '--repo',
    repo,
    '--json',
    'tagName,isDraft,isPrerelease,publishedAt'
  ])
  const commit = await execute('gh', ['api', `repos/${repo}/commits/${tag}`, '--jq', '.sha'])
  return { ...(JSON.parse(stdout) as GitHubReleaseInfo), sha: commit.stdout.trim() }
}

export async function resolvePublishedRelease(
  ref: string,
  sha: string,
  lookup: (tag: string) => Promise<GitHubReleaseInfo> = lookupGitHubRelease
): Promise<ParsedReleaseTag> {
  const parsed = parseReleaseTag(ref, sha)
  const release = await lookup(parsed.tag)
  if (
    release.tagName !== parsed.tag ||
    release.sha !== sha ||
    release.isDraft !== false ||
    release.isPrerelease !== false ||
    !release.publishedAt
  ) {
    throw new Error(`Expected a published stable GitHub release for ${parsed.tag} at ${sha}`)
  }
  return parsed
}

export function readReleaseContext(env: NodeJS.ProcessEnv = process.env): {
  ref: string
  sha: string
  repository: string
} {
  const { GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_REF, GITHUB_SHA } = env
  const allowedEvent = GITHUB_EVENT_NAME === 'release' || GITHUB_EVENT_NAME === 'workflow_dispatch'
  if (!allowedEvent || GITHUB_REPOSITORY !== REPOSITORY || !GITHUB_REF || !GITHUB_SHA) {
    throw new Error(`Publishing requires the ${REPOSITORY} release workflow`)
  }
  return { ref: GITHUB_REF, sha: GITHUB_SHA, repository: GITHUB_REPOSITORY }
}
