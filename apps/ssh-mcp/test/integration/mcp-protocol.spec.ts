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

async function connectInMemoryMcp(
  hosts: readonly SshHostProfile[] = TEST_HOSTS,
  getHosts?: () => Promise<readonly SshHostProfile[]>
) {
  const gateway = new FakeSshShellGateway()
  const server = buildSshMcpServer(
    {
      hosts,
      keychainService: DEFAULT_KEYCHAIN_SERVICE,
      connectTimeoutMs: 5_000,
      maxOutputBytes: 64 * 1024,
      maxTransferBytes: 50 * 1024 * 1024
    },
    {
      executors: gateway.executors,
      fileTransfer: gateway.fileTransfer,
      hasKeychainPassword: gateway.hasKeychainPassword,
      ...(getHosts ? { getHosts } : {})
    }
  )
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return { client, server, gateway }
}

describe('Unified SSH MCP protocol surface', () => {
  it('registers all five SSH and SFTP tools with annotations and outputSchema', async () => {
    const { client, server } = await connectInMemoryMcp()
    try {
      const { tools } = await client.listTools()
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        'ssh_download_file',
        'ssh_list_hosts',
        'ssh_run_readonly',
        'ssh_run_write',
        'ssh_upload_file'
      ])
      expect(tools.every((tool) => Boolean(tool.outputSchema))).toBe(true)

      const writeTool = tools.find((tool) => tool.name === 'ssh_run_write')
      expect(writeTool?.annotations).toMatchObject({
        destructiveHint: true,
        readOnlyHint: false,
        idempotentHint: false
      })
      const uploadTool = tools.find((tool) => tool.name === 'ssh_upload_file')
      expect(uploadTool?.annotations).toMatchObject({
        destructiveHint: true,
        readOnlyHint: false,
        idempotentHint: false
      })
      const downloadTool = tools.find((tool) => tool.name === 'ssh_download_file')
      expect(downloadTool?.annotations).toMatchObject({
        destructiveHint: false,
        readOnlyHint: false,
        idempotentHint: false
      })
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })

  it('lists both Windows and Linux hosts with shell kind and keychain readiness', async () => {
    const { client, server, gateway } = await connectInMemoryMcp()
    gateway.keychainReady = false
    try {
      const result = await client.callTool({ name: 'ssh_list_hosts', arguments: {} })
      expect(result.isError).not.toBe(true)
      const structured = result.structuredContent as {
        readonly hosts: readonly {
          readonly alias: string
          readonly os: string
          readonly shell: string
          readonly keychainReady: boolean
          readonly storeHint?: string
        }[]
      }
      expect(structured.hosts).toHaveLength(2)
      expect(structured.hosts[0]).toMatchObject({
        alias: 'win-01',
        os: 'windows',
        shell: 'powershell',
        keychainReady: false
      })
      expect(structured.hosts[1]).toMatchObject({
        alias: 'linux-01',
        os: 'linux',
        shell: 'bash',
        keychainReady: false
      })
      expect(structured.hosts[0]?.storeHint).toContain('ssh-mcp --set-password win-01')
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })

  it('routes Windows hosts to tree-sitter-pwsh and Linux hosts to tree-sitter-bash concurrently', async () => {
    const { client, server, gateway } = await connectInMemoryMcp()
    try {
      const [winOk, linuxOk] = await Promise.all([
        client.callTool({
          name: 'ssh_run_readonly',
          arguments: { host: 'win-01', script: 'Get-Service W3SVC' }
        }),
        client.callTool({
          name: 'ssh_run_readonly',
          arguments: { host: 'linux-01', script: 'docker ps && uptime', sudo: true }
        })
      ])
      expect(winOk.isError).not.toBe(true)
      expect(linuxOk.isError).not.toBe(true)

      const winBlocked = await client.callTool({
        name: 'ssh_run_readonly',
        arguments: { host: 'win-01', script: 'Stop-Service Spooler' }
      })
      expect(winBlocked.isError).toBe(true)
      expect(JSON.stringify(winBlocked.content)).toContain('Host \\"win-01\\" (windows/PowerShell)')

      const winSudo = await client.callTool({
        name: 'ssh_run_readonly',
        arguments: { host: 'win-01', script: 'Get-Date', sudo: true }
      })
      expect(winSudo.isError).toBe(true)

      const linuxBlocked = await client.callTool({
        name: 'ssh_run_readonly',
        arguments: { host: 'linux-01', script: 'rm -rf /tmp/demo' }
      })
      expect(linuxBlocked.isError).toBe(true)

      expect(gateway.executions).toHaveLength(2)
      expect(
        gateway.executions.map((e) => `${e.shell}:${String(e.sudo)}:${String(e.strict)}`).sort()
      ).toEqual(['bash:true:false', 'powershell:false:false'])
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })

  it('requires confirm=true for ssh_run_write and checks OS-specific syntax', async () => {
    const { client, server, gateway } = await connectInMemoryMcp()
    try {
      const unconfirmed = await client.callTool({
        name: 'ssh_run_write',
        arguments: { host: 'linux-01', script: 'systemctl restart nginx', confirm: false }
      })
      expect(unconfirmed.isError).toBe(true)

      const inlineSudoWrite = await client.callTool({
        name: 'ssh_run_write',
        arguments: { host: 'linux-01', script: 'sudo systemctl restart nginx', confirm: true }
      })
      expect(inlineSudoWrite.isError).toBe(true)

      const winWrite = await client.callTool({
        name: 'ssh_run_write',
        arguments: { host: 'win-01', script: 'Restart-Service Spooler', confirm: true }
      })
      expect(winWrite.isError).not.toBe(true)

      const linuxWrite = await client.callTool({
        name: 'ssh_run_write',
        arguments: {
          host: 'linux-01',
          script: 'systemctl restart nginx',
          sudo: true,
          confirm: true
        }
      })
      expect(linuxWrite.isError).not.toBe(true)
      expect(
        gateway.executions.map((e) => `${e.shell}:${String(e.sudo)}:${String(e.strict)}`)
      ).toEqual(['powershell:false:true', 'bash:true:true'])
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })

  it('hot-reloads hosts on each call and rejects unknown aliases', async () => {
    let dynamicHosts: readonly SshHostProfile[] = []
    const { client, server, gateway } = await connectInMemoryMcp([], () =>
      Promise.resolve(dynamicHosts)
    )
    try {
      const before = await client.callTool({ name: 'ssh_list_hosts', arguments: {} })
      expect((before.structuredContent as { hosts: unknown[] }).hosts).toHaveLength(0)

      dynamicHosts = TEST_HOSTS
      const after = await client.callTool({ name: 'ssh_list_hosts', arguments: {} })
      expect((after.structuredContent as { hosts: unknown[] }).hosts).toHaveLength(2)

      const denied = await client.callTool({
        name: 'ssh_run_readonly',
        arguments: { host: 'unknown-host', script: 'uptime' }
      })
      expect(denied.isError).toBe(true)
      expect(JSON.stringify(denied.content)).toContain('win-01 (windows), linux-01 (linux)')
      expect(gateway.executions).toHaveLength(0)
    } finally {
      await Promise.all([client.close(), server.close()])
    }
  })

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
})
