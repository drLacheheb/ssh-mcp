import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { packAllMcpApps, publishAppsToNpm, publishMcpReleaseAssets } from './publish-mcp.ts'
import { REPOSITORY } from './release.ts'

const SHA = '0123456789abcdef0123456789abcdef01234567'
const PUBLISHED = {
  sha: SHA,
  tagName: 'v0.1.0',
  isDraft: false,
  isPrerelease: false,
  publishedAt: '2026-12-30T00:00:00Z'
}

async function createTempAppsRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ssh-mcp-release-test-'))
  const dir = path.join(root, 'ssh-mcp')
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, 'package.json'),
    `${JSON.stringify(
      {
        name: '@drlacheheb/ssh-mcp',
        version: '0.1.0',
        bin: { 'ssh-mcp': './dist/index.js' },
        devDependencies: { '@ssh-mcp/ssh-core': 'workspace:*' }
      },
      null,
      2
    )}\n`
  )
  return root
}

await test('packs scoped MCP app into unscoped tarball, strips devDependencies, and restores manifest', async () => {
  const appsRoot = await createTempAppsRoot()
  const outputDir = path.join(appsRoot, 'release-out')
  const bytes = Buffer.from('fake-tgz-bytes')
  const expectedSha = createHash('sha256').update(bytes).digest('hex')
  let packedManifest: Record<string, unknown> = {}
  try {
    const assets = await packAllMcpApps({
      appsRoot,
      outputDir,
      run: async (_bin, args, cwd) => {
        packedManifest = JSON.parse(
          await readFile(path.join(cwd, 'package.json'), 'utf8')
        ) as Record<string, unknown>
        const dest = args[2] ?? ''
        await writeFile(path.join(dest, 'drlacheheb-ssh-mcp-0.1.0.tgz'), bytes)
        return 'drlacheheb-ssh-mcp-0.1.0.tgz'
      }
    })
    assert.equal(packedManifest.devDependencies, undefined)
    assert.deepEqual(
      assets.map((asset) => asset.tarballName),
      ['ssh-mcp.tgz']
    )
    assert.equal(assets[0]?.sha256, expectedSha)
    const checksumText = await readFile(path.join(outputDir, 'ssh-mcp.tgz.sha256'), 'utf8')
    assert.equal(checksumText, `${expectedSha}  ssh-mcp.tgz\n`)
    const restored = JSON.parse(
      await readFile(path.join(appsRoot, 'ssh-mcp/package.json'), 'utf8')
    ) as { devDependencies?: Record<string, string> }
    assert.equal(restored.devDependencies?.['@ssh-mcp/ssh-core'], 'workspace:*')
  } finally {
    await rm(appsRoot, { recursive: true, force: true })
  }
})

await test('uploads GitHub Release assets, stages to npm, restores manifest, and cleans staging', async () => {
  const appsRoot = await createTempAppsRoot()
  const bytes = Buffer.from('release-tarball')
  const calls: { binary: string; args: string[] }[] = []
  let stagingDir = ''
  try {
    const result = await publishMcpReleaseAssets(
      { ref: 'refs/tags/v0.1.0', sha: SHA, appsRoot },
      async (binary, args) => {
        calls.push({ binary, args })
        if (binary === 'npm' && args[0] === 'pack') {
          stagingDir = args[2] ?? ''
          await writeFile(path.join(stagingDir, 'drlacheheb-ssh-mcp-0.1.0.tgz'), bytes)
        }
        return ''
      },
      () => Promise.resolve(PUBLISHED)
    )
    assert.equal(result.tag, 'v0.1.0')
    assert.equal(result.version, '0.1.0')
    assert.equal(calls.length, 3)
    const [, ghCall, npmCall] = calls
    assert.ok(ghCall)
    assert.deepEqual(ghCall.args.slice(0, 3), ['release', 'upload', 'v0.1.0'])
    assert.deepEqual(ghCall.args.slice(5), ['--repo', REPOSITORY, '--clobber'])
    assert.deepEqual(npmCall, { binary: 'npm', args: ['stage', 'publish', '--access', 'public'] })
    const restored = JSON.parse(
      await readFile(path.join(appsRoot, 'ssh-mcp/package.json'), 'utf8')
    ) as { version: string }
    assert.equal(restored.version, '0.1.0')
    await assert.rejects(() => access(stagingDir))
  } finally {
    await rm(appsRoot, { recursive: true, force: true })
  }
})

await test('supports npm dry-run publishing and rejects invalid tags before running npm or gh', async () => {
  const appsRoot = await createTempAppsRoot()
  const dryCalls: string[][] = []
  let invoked = false
  const spyRun = () => {
    invoked = true
    return Promise.resolve('')
  }
  try {
    await publishAppsToNpm({
      appsRoot,
      dryRun: true,
      run: (_bin, args) => {
        dryCalls.push(args)
        return Promise.resolve('')
      }
    })
    assert.deepEqual(dryCalls, [['publish', '--access', 'public', '--dry-run']])
    await assert.rejects(() =>
      publishMcpReleaseAssets({ ref: 'refs/tags/v0.1.0-beta.1', sha: SHA, appsRoot }, spyRun)
    )
    await assert.rejects(() =>
      publishMcpReleaseAssets({ ref: 'refs/tags/ssh-mcp@0.1.0', sha: SHA, appsRoot }, spyRun)
    )
    await assert.rejects(() =>
      publishMcpReleaseAssets({ ref: 'refs/tags/v0.1.0', sha: SHA, appsRoot }, spyRun, () =>
        Promise.resolve({ ...PUBLISHED, isPrerelease: true })
      )
    )
    assert.equal(invoked, false)
  } finally {
    await rm(appsRoot, { recursive: true, force: true })
  }
})
