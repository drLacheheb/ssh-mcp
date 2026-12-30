import process from 'node:process'

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readPackageVersion } from '@ssh-mcp/mcp-kit/version'
import { handleSshHostCli } from '@ssh-mcp/ssh-core/cli'

import { buildSshMcpServer } from './container'
import { readRuntimeConfig } from './infrastructure/config'

async function main(): Promise<void> {
  const baseConfig = readRuntimeConfig(process.env)
  const version = readPackageVersion(new URL('../package.json', import.meta.url))
  if (
    await handleSshHostCli(process.argv.slice(2), {
      config: baseConfig,
      cliName: 'ssh-mcp',
      version
    })
  ) {
    return
  }
  const server = buildSshMcpServer(baseConfig)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((error: unknown) => {
  console.error('SSH MCP server failed:', error)
  process.exit(1)
})
