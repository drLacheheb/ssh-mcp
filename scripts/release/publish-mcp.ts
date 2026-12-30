import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

import {
  type GitHubReleaseInfo,
  lookupGitHubRelease,
  readReleaseContext,
  REPOSITORY,
  resolvePublishedRelease
} from './release.ts'

const execute = promisify(execFile)

export type RunCommand = (binary: 'npm' | 'gh', args: string[], cwd: string) => Promise<string>

export interface PackedMcpAsset {
  readonly packageName: string
  readonly version: string
  readonly tarballName: string
  readonly checksumName: string
  readonly tarballPath: string
  readonly checksumPath: string
  readonly sha256: string
}

export interface PublishMcpResult {
  readonly tag: string
  readonly appName?: string | undefined
  readonly version: string
  readonly assets: readonly PackedMcpAsset[]
}

async function runCli(binary: 'npm' | 'gh', args: string[], cwd: string): Promise<string> {
  const { stdout } = await execute(binary, args, { cwd })
  return stdout.trim()
}

interface AppManifest {
  readonly name?: unknown
  readonly version?: unknown
  readonly bin?: unknown
}

export interface DiscoveredMcpApp {
  readonly dir: string
  readonly name: string
  readonly version: string
}

export async function discoverMcpApps(appsRoot: string): Promise<DiscoveredMcpApp[]> {
  const entries = await readdir(appsRoot, { withFileTypes: true })
  const apps: DiscoveredMcpApp[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }
    const candidate = path.join(appsRoot, entry.name)
    try {
      const raw = await readFile(path.join(candidate, 'package.json'), 'utf8')
      const manifest = JSON.parse(raw) as AppManifest
      if (typeof manifest.name === 'string' && manifest.name.trim().length > 0 && manifest.bin) {
        const version = typeof manifest.version === 'string' ? manifest.version : '0.0.0'
        apps.push({ dir: candidate, name: manifest.name.trim(), version })
      }
    } catch {
      continue
    }
  }
  return apps.sort((a, b) => a.name.localeCompare(b.name))
}

function selectTargetApps(
  discovered: readonly DiscoveredMcpApp[],
  appName: string | undefined
): readonly DiscoveredMcpApp[] {
  if (!appName) {
    return discovered
  }
  const matched = discovered.filter((app) => app.name === appName)
  if (matched.length === 0) {
    const available = discovered.map((app) => app.name).join(', ') || '(none)'
    throw new Error(`No MCP app named "${appName}" found (available: ${available})`)
  }
  return matched
}

async function writeTarballChecksum(outputDir: string, tarballName: string) {
  const tarballPath = path.join(outputDir, tarballName)
  const checksumName = `${tarballName}.sha256`
  const sha256 = createHash('sha256')
    .update(await readFile(tarballPath))
    .digest('hex')
  const checksumPath = path.join(outputDir, checksumName)
  await writeFile(checksumPath, `${sha256}  ${tarballName}\n`, 'utf8')
  return { tarballPath, checksumName, checksumPath, sha256 }
}

async function packSingleApp(options: {
  app: DiscoveredMcpApp
  outputDir: string
  versionOverride?: string | undefined
  run: RunCommand
}): Promise<PackedMcpAsset> {
  const manifestPath = path.join(options.app.dir, 'package.json')
  const raw = await readFile(manifestPath, 'utf8')
  const targetVersion = options.versionOverride ?? options.app.version
  if (options.versionOverride) {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    await writeFile(
      manifestPath,
      `${JSON.stringify({ ...parsed, version: targetVersion }, null, 2)}\n`,
      'utf8'
    )
  }
  try {
    await options.run('npm', ['pack', '--pack-destination', options.outputDir], options.app.dir)
  } finally {
    if (options.versionOverride) {
      await writeFile(manifestPath, raw, 'utf8')
    }
  }
  const tarballName = `${options.app.name}.tgz`
  await rename(
    path.join(options.outputDir, `${options.app.name}-${targetVersion}.tgz`),
    path.join(options.outputDir, tarballName)
  )
  const checksum = await writeTarballChecksum(options.outputDir, tarballName)
  return { packageName: options.app.name, version: targetVersion, tarballName, ...checksum }
}

export async function packAllMcpApps(options: {
  appsRoot: string
  outputDir: string
  appName?: string | undefined
  versionOverride?: string | undefined
  run?: RunCommand | undefined
}): Promise<PackedMcpAsset[]> {
  const run = options.run ?? runCli
  const discovered = await discoverMcpApps(options.appsRoot)
  if (discovered.length === 0) {
    throw new Error(`No MCP apps with a bin entry found under ${options.appsRoot}`)
  }
  const targets = selectTargetApps(discovered, options.appName)
  await mkdir(options.outputDir, { recursive: true })
  const assets: PackedMcpAsset[] = []
  for (const app of targets) {
    assets.push(
      await packSingleApp({
        app,
        outputDir: options.outputDir,
        versionOverride: options.versionOverride,
        run
      })
    )
  }
  return assets
}

export async function publishMcpReleaseAssets(
  input: { ref: string; sha: string; appsRoot: string; repository?: string | undefined },
  run: RunCommand = runCli,
  lookup: (tag: string) => Promise<GitHubReleaseInfo> = lookupGitHubRelease
): Promise<PublishMcpResult> {
  const release = await resolvePublishedRelease(input.ref, input.sha, lookup)
  const repo = input.repository ?? REPOSITORY
  const stagingDir = await mkdtemp(path.join(os.tmpdir(), 'ssh-mcp-pack-'))
  try {
    const assets = await packAllMcpApps({
      appsRoot: input.appsRoot,
      outputDir: stagingDir,
      appName: release.appName,
      versionOverride: release.version,
      run
    })
    const uploadFiles = assets.flatMap((asset) => [asset.tarballPath, asset.checksumPath])
    await run(
      'gh',
      ['release', 'upload', release.tag, ...uploadFiles, '--repo', repo, '--clobber'],
      input.appsRoot
    )
    return { tag: release.tag, appName: release.appName, version: release.version, assets }
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}

async function writeStepSummary(result: PublishMcpResult, repo: string): Promise<void> {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) {
    return
  }
  const lines = [`## SSH MCP Release Assets (${result.tag})`, '']
  for (const asset of result.assets) {
    const url = `https://github.com/${repo}/releases/download/${result.tag}/${asset.tarballName}`
    lines.push(`- **${asset.packageName}** (\`${asset.tarballName}\`)`)
    lines.push(`  - SHA256: \`${asset.sha256}\``)
    lines.push(`  - Install: \`npm install -g ${url}\``)
  }
  await appendFile(summaryPath, `${lines.join('\n')}\n`)
}

function readFlagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  return idx >= 0 ? args[idx + 1] : undefined
}

async function runCliMain(): Promise<void> {
  const args = process.argv.slice(2)
  const appsRoot = path.resolve(process.cwd(), 'apps')
  if (args.includes('--pack-only')) {
    const outputDir = path.resolve(process.cwd(), readFlagValue(args, '--out') ?? 'release')
    const appName = readFlagValue(args, '--app')
    const assets = await packAllMcpApps({ appsRoot, outputDir, appName })
    for (const asset of assets) {
      console.info(`Packed ${asset.tarballName} (${asset.version}) -> ${asset.tarballPath}`)
      console.info(`  SHA256: ${asset.sha256}`)
    }
    return
  }
  const ctx = readReleaseContext()
  const result = await publishMcpReleaseAssets({ ...ctx, appsRoot })
  await writeStepSummary(result, ctx.repository)
}

if (import.meta.main) {
  await runCliMain()
}
