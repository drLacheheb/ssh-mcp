import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { DEFAULT_KEYCHAIN_SERVICE, type SshHostProfile } from '@ssh-mcp/ssh-core'
import { describe, expect, it } from 'vitest'

import { buildSshMcpServer } from '../../src/container'
import { FakeSshShellGateway } from '../mocks/FakeSshShellGateway'

const TEST_HOSTS: readonly SshHostProfile[] = [
  {
    alias: 'win-01',
    host: '192.0.2.10',
    port: 22,
    username: 'ops',
    os: 'windows',
    keychainService: DEFAULT_KEYCHAIN_SERVICE
  },
  {
    alias: 'linux-01',
    host: '192.0.2.20',
    port: 22,
    username: 'deploy',
    os: 'linux',
    keychainService: DEFAULT_KEYCHAIN_SERVICE
  }
]

async function connectInMemoryMcp() {
  const gateway = new FakeSshShellGateway()
  const server = buildSshMcpServer(
    {
      hosts: TEST_HOSTS,
      keychainService: DEFAULT_KEYCHAIN_SERVICE,
      connectTimeoutMs: 5_000,
      maxOutputBytes: 64 * 1024,
      maxTransferBytes: 50 * 1024 * 1024
    },
    {
      executors: gateway.executors,
      fileTransfer: gateway.fileTransfer,
      hasKeychainPassword: gateway.hasKeychainPassword
    }
  )
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return { client, server, gateway }
}

describe('Unified SSH MCP file and SFTP tools', () => {
  it('supports ssh_download_file and confirmed ssh_upload_file with path normalization and guards', async () => {
    const { client, server, gateway } = await connectInMemoryMcp()
    try {
      const dl = await client.callTool({
        name: 'ssh_download_file',
        arguments: {
          host: 'win-01',
          remotePath: 'C:\\Logs\\app.log',
          localPath: '/tmp/app.log'
        }
      })
      expect(dl.isError).not.toBe(true)
      expect(dl.structuredContent).toMatchObject({
        host: 'win-01',
        os: 'windows',
        direction: 'download',
        remotePath: '/C:/Logs/app.log',
        localPath: '/tmp/app.log',
        bytes: 128
      })

      const unconfirmed = await client.callTool({
        name: 'ssh_upload_file',
        arguments: {
          host: 'linux-01',
          localPath: '/tmp/app.conf',
          remotePath: '/etc/app.conf',
          confirm: false
        }
      })
      expect(unconfirmed.isError).toBe(true)

      const traversal = await client.callTool({
        name: 'ssh_download_file',
        arguments: {
          host: 'linux-01',
          remotePath: '/var/log/../etc/shadow',
          localPath: '/tmp/shadow'
        }
      })
      expect(traversal.isError).toBe(true)

      const ul = await client.callTool({
        name: 'ssh_upload_file',
        arguments: {
          host: 'linux-01',
          localPath: '/tmp/app.conf',
          remotePath: '/tmp/remote.conf',
          overwrite: true,
          confirm: true
        }
      })
      expect(ul.isError).not.toBe(true)
      expect(gateway.transfers.map((t) => `${t.direction}:${t.options.remotePath}`)).toEqual([
        'download:/C:/Logs/app.log',
        'upload:/tmp/remote.conf'
      ])
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })

  it('supports cross-OS ssh_read_file with line ranges, tail mode, and validation guards', async () => {
    const { client, server, gateway } = await connectInMemoryMcp()
    try {
      const winRange = await client.callTool({
        name: 'ssh_read_file',
        arguments: { host: 'win-01', path: 'C:\\Logs\\app.log', fromLine: 10, lines: 25 }
      })
      expect(winRange.isError).not.toBe(true)
      expect(winRange.structuredContent).toMatchObject({
        host: 'win-01',
        os: 'windows',
        path: '/C:/Logs/app.log',
        mode: 'range',
        fromLine: 10
      })

      const linuxTail = await client.callTool({
        name: 'ssh_read_file',
        arguments: { host: 'linux-01', path: '/var/log/app.log', tail: true, lines: 50 }
      })
      expect(linuxTail.isError).not.toBe(true)
      expect(linuxTail.structuredContent).toMatchObject({
        host: 'linux-01',
        os: 'linux',
        path: '/var/log/app.log',
        mode: 'tail'
      })

      const invalidCombo = await client.callTool({
        name: 'ssh_read_file',
        arguments: { host: 'linux-01', path: '/var/log/app.log', fromLine: 5, tail: true }
      })
      expect(invalidCombo.isError).toBe(true)

      const traversal = await client.callTool({
        name: 'ssh_read_file',
        arguments: { host: 'linux-01', path: '/var/log/../etc/passwd' }
      })
      expect(traversal.isError).toBe(true)

      expect(gateway.reads).toHaveLength(2)
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })

  it('supports cross-OS ssh_list_dir with glob, sorting, and path guards', async () => {
    const { client, server, gateway } = await connectInMemoryMcp()
    try {
      const winDir = await client.callTool({
        name: 'ssh_list_dir',
        arguments: { host: 'win-01', path: 'C:\\Logs\\', glob: '*.log', sortBy: 'modified' }
      })
      expect(winDir.isError).not.toBe(true)
      expect(winDir.structuredContent).toMatchObject({
        host: 'win-01',
        os: 'windows',
        path: '/C:/Logs',
        returned: 2
      })

      const linuxRoot = await client.callTool({
        name: 'ssh_list_dir',
        arguments: { host: 'linux-01', path: '/', limit: 20 }
      })
      expect(linuxRoot.isError).not.toBe(true)
      expect(linuxRoot.structuredContent).toMatchObject({ host: 'linux-01', path: '/' })

      const badGlob = await client.callTool({
        name: 'ssh_list_dir',
        arguments: { host: 'linux-01', path: '/var/log', glob: '../etc/*' }
      })
      expect(badGlob.isError).toBe(true)

      const traversal = await client.callTool({
        name: 'ssh_list_dir',
        arguments: { host: 'linux-01', path: '/var/log/../../etc' }
      })
      expect(traversal.isError).toBe(true)

      expect(gateway.dirListings).toHaveLength(2)
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })
})
