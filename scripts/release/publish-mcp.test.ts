import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { packAllMcpApps, publishMcpReleaseAssets } from './publish-mcp.ts'
import { REPOSITORY } from './release.ts'

const SHA = '0123456789abcdef0123456789abcdef01234567'

async function createTempAppsRoot(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ssh-mcp-release-test-'))
  const dir = path.join(root, 'ssh-mcp')
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: 'ssh-mcp', version: '0.1.0', private: true, bin: { 'ssh-mcp': './dist/index.js' } }, null, 2)}\n`
  )
  return root
}

await test('packs MCP apps locally with sha256 checksums', async () => {
  const appsRoot = await createTempAppsRoot()
  const outputDir = path.join(appsRoot, 'release-out')
  const bytes = Buffer.from('fake-tgz-bytes')
  const expectedSha = createHash('sha256').update(bytes).digest('hex')
  try {
    const assets = await packAllMcpApps({
      appsRoot,
      outputDir,
      run: async (_bin, args) => {
        const dest = args[2] ?? ''
        await writeFile(path.join(dest, 'ssh-mcp-0.1.0.tgz'), bytes)
        return 'ssh-mcp-0.1.0.tgz'
      }
    })
    assert.deepEqual(
      assets.map((asset) => asset.tarballName),
      ['ssh-mcp.tgz']
    )
    assert.equal(assets[0]?.sha256, expectedSha)
    const checksumText = await readFile(path.join(outputDir, 'ssh-mcp.tgz.sha256'), 'utf8')
    assert.equal(checksumText, `${expectedSha}  ssh-mcp.tgz\n`)
  } finally {
    await rm(appsRoot, { recursive: true, force: true })
  }
})

await test('publishes stable vMAJOR.MINOR.PATCH release, restores manifest, and cleans staging', async () => {
  const appsRoot = await createTempAppsRoot()
  const bytes = Buffer.from('release-tarball')
  const calls: { binary: string; args: string[] }[] = []
  let stagingDir = ''
  try {
    const result = await publishMcpReleaseAssets(
      { ref: 'refs/tags/v0.1.0', sha: SHA, appsRoot },
      async (binary, args) => {
        calls.push({ binary, args })
        if (binary === 'npm') {
          stagingDir = args[2] ?? ''
          await writeFile(path.join(stagingDir, 'ssh-mcp-0.1.0.tgz'), bytes)
        }
        return ''
      },
      () =>
        Promise.resolve({
          sha: SHA,
          tagName: 'v0.1.0',
          isDraft: false,
          isPrerelease: false,
          publishedAt: '2026-12-30T00:00:00Z'
        })
    )
    assert.equal(result.tag, 'v0.1.0')
    assert.equal(result.version, '0.1.0')
    assert.equal(calls.length, 2)
    const [, ghCall] = calls
    assert.ok(ghCall)
    assert.deepEqual(ghCall.args.slice(0, 3), ['release', 'upload', 'v0.1.0'])
    assert.deepEqual(ghCall.args.slice(5), ['--repo', REPOSITORY, '--clobber'])
    await assert.rejects(() => access(stagingDir))
  } finally {
    await rm(appsRoot, { recursive: true, force: true })
  }
})

await test('rejects prereleases and unknown app tags before running npm or gh', async () => {
  const appsRoot = await createTempAppsRoot()
  let invoked = false
  const spyRun = () => {
    invoked = true
    return Promise.resolve('')
  }
  try {
    await assert.rejects(() =>
      publishMcpReleaseAssets({ ref: 'refs/tags/v0.1.0-beta.1', sha: SHA, appsRoot }, spyRun)
    )
    await assert.rejects(() =>
      publishMcpReleaseAssets(
        { ref: 'refs/tags/unknown-mcp@0.1.0', sha: SHA, appsRoot },
        spyRun,
        () =>
          Promise.resolve({
            sha: SHA,
            tagName: 'unknown-mcp@0.1.0',
            isDraft: false,
            isPrerelease: false,
            publishedAt: '2026-12-30T00:00:00Z'
          })
      )
    )
    assert.equal(invoked, false)
  } finally {
    await rm(appsRoot, { recursive: true, force: true })
  }
})
