import { execFile, spawn } from 'node:child_process'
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
  resolvePublishedVersion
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
  readonly version: string
  readonly assets: readonly PackedMcpAsset[]
}

async function runCli(binary: 'npm' | 'gh', args: string[], cwd: string): Promise<string> {
  const { stdout } = await execute(binary, args, { cwd })
  return stdout.trim()
}

function runCliInteractive(binary: 'npm' | 'gh', args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, stdio: 'inherit' })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolve('')
        return
      }
      reject(new Error(`${binary} ${args.join(' ')} exited with code ${String(code)}`))
    })
  })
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

export function packedTarballFilename(packageName: string, version: string): string {
  const slug = packageName.replace(/^@/, '').replaceAll('/', '-')
  return `${slug}-${version}.tgz`
}

export function releaseTarballName(packageName: string): string {
  const slash = packageName.indexOf('/')
  const unscoped = slash >= 0 ? packageName.slice(slash + 1) : packageName
  return `${unscoped}.tgz`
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

async function withPublishableManifest<T>(
  options: { app: DiscoveredMcpApp; versionOverride?: string | undefined },
  action: (targetVersion: string) => Promise<T>
): Promise<T> {
  const manifestPath = path.join(options.app.dir, 'package.json')
  const raw = await readFile(manifestPath, 'utf8')
  const targetVersion = options.versionOverride ?? options.app.version
  const parsed = JSON.parse(raw) as Record<string, unknown>
  const { devDependencies: _dev, ...publishable } = parsed
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...publishable, version: targetVersion }, null, 2)}\n`,
    'utf8'
  )
  try {
    return await action(targetVersion)
  } finally {
    await writeFile(manifestPath, raw, 'utf8')
  }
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
  const targetVersion = await withPublishableManifest(options, async (version) => {
    await options.run('npm', ['pack', '--pack-destination', options.outputDir], options.app.dir)
    return version
  })
  const tarballName = releaseTarballName(options.app.name)
  await rename(
    path.join(options.outputDir, packedTarballFilename(options.app.name, targetVersion)),
    path.join(options.outputDir, tarballName)
  )
  const checksum = await writeTarballChecksum(options.outputDir, tarballName)
  return { packageName: options.app.name, version: targetVersion, tarballName, ...checksum }
}

export async function packAllMcpApps(options: {
  appsRoot: string
  outputDir: string
  versionOverride?: string | undefined
  run?: RunCommand | undefined
}): Promise<PackedMcpAsset[]> {
  const run = options.run ?? runCli
  const discovered = await discoverMcpApps(options.appsRoot)
  if (discovered.length === 0) {
    throw new Error(`No MCP apps with a bin entry found under ${options.appsRoot}`)
  }
  await mkdir(options.outputDir, { recursive: true })
  const assets: PackedMcpAsset[] = []
  for (const app of discovered) {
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

export async function publishAppsToNpm(options: {
  appsRoot: string
  versionOverride?: string | undefined
  staged?: boolean | undefined
  dryRun?: boolean | undefined
  otp?: string | undefined
  run?: RunCommand | undefined
}): Promise<{ readonly packageName: string; readonly version: string }[]> {
  const run = options.run ?? runCli
  const discovered = await discoverMcpApps(options.appsRoot)
  if (discovered.length === 0) {
    throw new Error(`No MCP apps with a bin entry found under ${options.appsRoot}`)
  }
  const args = options.staged
    ? ['stage', 'publish', '--access', 'public']
    : ['publish', '--access', 'public']
  if (options.dryRun) {
    args.push('--dry-run')
  }
  if (options.otp) {
    args.push('--otp', options.otp)
  }
  const published: { readonly packageName: string; readonly version: string }[] = []
  for (const app of discovered) {
    const version = await withPublishableManifest(
      { app, versionOverride: options.versionOverride },
      async (targetVersion) => {
        await run('npm', args, app.dir)
        return targetVersion
      }
    )
    published.push({ packageName: app.name, version })
  }
  return published
}

export async function publishMcpReleaseAssets(
  input: { ref: string; sha: string; appsRoot: string; repository?: string | undefined },
  run: RunCommand = runCli,
  lookup: (tag: string) => Promise<GitHubReleaseInfo> = lookupGitHubRelease
): Promise<PublishMcpResult> {
  const version = await resolvePublishedVersion(input.ref, input.sha, lookup)
  const tag = `v${version}`
  const repo = input.repository ?? REPOSITORY
  const stagingDir = await mkdtemp(path.join(os.tmpdir(), 'ssh-mcp-pack-'))
  try {
    const assets = await packAllMcpApps({
      appsRoot: input.appsRoot,
      outputDir: stagingDir,
      versionOverride: version,
      run
    })
    const uploadFiles = assets.flatMap((asset) => [asset.tarballPath, asset.checksumPath])
    await run(
      'gh',
      ['release', 'upload', tag, ...uploadFiles, '--repo', repo, '--clobber'],
      input.appsRoot
    )
    await publishAppsToNpm({
      appsRoot: input.appsRoot,
      versionOverride: version,
      staged: true,
      run
    })
    return { tag, version, assets }
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}

async function writeStepSummary(result: PublishMcpResult, repo: string): Promise<void> {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) {
    return
  }
  const lines = [`## SSH MCP Release (${result.tag})`, '']
  for (const asset of result.assets) {
    const url = `https://github.com/${repo}/releases/latest/download/${asset.tarballName}`
    lines.push(`- **${asset.packageName}** (\`${asset.tarballName}\`)`)
    lines.push(`  - SHA256: \`${asset.sha256}\``)
    lines.push(
      '  - npm: staged for 2FA approval (`npm stage list` -> `npm stage approve <stage-id>`)'
    )
    lines.push(`  - Install (npm, after approval): \`npm install -g ${asset.packageName}\``)
    lines.push(`  - Install (GitHub Release): \`npm install -g ${url}\``)
  }
  await appendFile(summaryPath, `${lines.join('\n')}\n`)
}

function readFlagValue(args: readonly string[], flag: string): string | undefined {
  const prefix = `${flag}=`
  const inline = args.find((arg) => arg.startsWith(prefix))
  if (inline) {
    return inline.slice(prefix.length)
  }
  const idx = args.indexOf(flag)
  return idx >= 0 ? args[idx + 1] : undefined
}

async function runCliMain(): Promise<void> {
  const args = process.argv.slice(2)
  const appsRoot = path.resolve(process.cwd(), 'apps')
  if (args.includes('--pack-only')) {
    const outputDir = path.resolve(process.cwd(), readFlagValue(args, '--out') ?? 'release')
    const assets = await packAllMcpApps({ appsRoot, outputDir })
    for (const asset of assets) {
      console.info(`Packed ${asset.tarballName} (${asset.version}) -> ${asset.tarballPath}`)
      console.info(`  SHA256: ${asset.sha256}`)
    }
    return
  }
  if (args.includes('--publish-npm')) {
    const staged = args.includes('--staged')
    const published = await publishAppsToNpm({
      appsRoot,
      versionOverride: readFlagValue(args, '--version'),
      staged,
      dryRun: args.includes('--dry-run'),
      otp: readFlagValue(args, '--otp'),
      run: runCliInteractive
    })
    const verb = staged ? 'Staged' : 'Published'
    for (const pkg of published) {
      console.info(`${verb} ${pkg.packageName}@${pkg.version} on npm`)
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
