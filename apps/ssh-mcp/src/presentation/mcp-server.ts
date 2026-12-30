import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { DESTRUCTIVE_ANNOTATIONS, executeTool, READ_ONLY_ANNOTATIONS } from '@ssh-mcp/mcp-kit'

import type { SshUseCases } from '../application/use-cases'
import {
  BaseRunInputSchema,
  DownloadFileInputSchema,
  FileTransferOutputSchema,
  ListDirInputSchema,
  ListDirOutputSchema,
  ListHostsOutputSchema,
  ReadFileInputSchema,
  ReadFileOutputSchema,
  RunSshOutputSchema,
  RunWriteInputSchema,
  UploadFileInputSchema
} from './schemas'

export interface SshMcpDependencies {
  readonly serverVersion?: string | undefined
  readonly useCases: SshUseCases
}

const SERVER_INSTRUCTIONS = [
  'Unified SSH MCP server for Windows (PowerShell) and Linux (Bash) using OS keychain credentials (no .env or config passwords).',
  '1. Call ssh_list_hosts first to inspect configured host aliases, target OS, shell (powershell or bash), and keychain readiness.',
  '2. Prefer ssh_list_dir and ssh_read_file for browsing directories and reading logs or configs on both Windows and Linux (use sortBy=modified and tail=true for recent logs).',
  '3. Prefer ssh_run_readonly for shell diagnostics. On Linux, pass sudo=true instead of writing sudo inside the script.',
  '4. Use ssh_run_write only for explicit state-changing tasks after confirming intent with the user (requires confirm=true).',
  '5. Use ssh_download_file to fetch remote files over SFTP and ssh_upload_file (requires confirm=true) to upload local files; both require full paths and refuse to overwrite unless overwrite=true.',
  '6. Sessions are stateless (cd does not persist between calls) and non-interactive (avoid -f/--follow, prompts, or unbounded logs; use head/tail/Select-Object -First).'
].join('\n')

const FILE_DOWNLOAD_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false
} as const

function registerRunTools(server: McpServer, useCases: SshUseCases): void {
  server.registerTool(
    'ssh_run_readonly',
    {
      title: 'Run Read-Only SSH Script (AST-Guarded)',
      description:
        'Validate a script locally as read-only (PowerShell on Windows, Bash on Linux), then execute it over SSH.',
      inputSchema: BaseRunInputSchema,
      outputSchema: RunSshOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS
    },
    executeTool((args) => useCases.runReadOnly(args))
  )

  server.registerTool(
    'ssh_run_write',
    {
      title: 'Run Write SSH Script (Confirmed)',
      description:
        'Validate script syntax locally (PowerShell on Windows, Bash on Linux) and execute a state-changing script over SSH when confirm=true.',
      inputSchema: RunWriteInputSchema,
      outputSchema: RunSshOutputSchema,
      annotations: DESTRUCTIVE_ANNOTATIONS
    },
    executeTool((args) => useCases.runWrite(args))
  )
}

function registerTransferTools(server: McpServer, useCases: SshUseCases): void {
  server.registerTool(
    'ssh_download_file',
    {
      title: 'Download Remote File (SFTP)',
      description:
        'Download a file from an allowlisted Windows or Linux host over SFTP to a local path. Refuses to overwrite existing local files unless overwrite=true.',
      inputSchema: DownloadFileInputSchema,
      outputSchema: FileTransferOutputSchema,
      annotations: FILE_DOWNLOAD_ANNOTATIONS
    },
    executeTool((args) => useCases.downloadFile(args))
  )

  server.registerTool(
    'ssh_upload_file',
    {
      title: 'Upload Local File (SFTP, Confirmed)',
      description:
        'Upload a local file to an allowlisted Windows or Linux host over SFTP when confirm=true. Refuses to overwrite existing remote files unless overwrite=true.',
      inputSchema: UploadFileInputSchema,
      outputSchema: FileTransferOutputSchema,
      annotations: DESTRUCTIVE_ANNOTATIONS
    },
    executeTool((args) => useCases.uploadFile(args))
  )
}

function registerReadTools(server: McpServer, useCases: SshUseCases): void {
  server.registerTool(
    'ssh_list_dir',
    {
      title: 'List Remote Directory (Cross-OS SFTP)',
      description:
        'List files and subdirectories in a remote Windows or Linux directory over SFTP with optional wildcard glob filtering, sorting, and entry limit.',
      inputSchema: ListDirInputSchema,
      outputSchema: ListDirOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS
    },
    executeTool((args) => useCases.listDir(args))
  )

  server.registerTool(
    'ssh_read_file',
    {
      title: 'Read Remote File Lines (Cross-OS)',
      description:
        'Read a bounded line range or tail of a remote text file over SFTP on Windows or Linux without writing shell commands. Rejects binary files and caps output size.',
      inputSchema: ReadFileInputSchema,
      outputSchema: ReadFileOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS
    },
    executeTool((args) => useCases.readFile(args))
  )
}

export function createSshMcpServer(deps: SshMcpDependencies): McpServer {
  const server = new McpServer(
    { name: 'ssh', version: deps.serverVersion ?? '0.1.0' },
    { instructions: SERVER_INSTRUCTIONS }
  )

  server.registerTool(
    'ssh_list_hosts',
    {
      title: 'List Configured SSH Hosts',
      description:
        'List configured Windows and Linux SSH hosts, their shell type, and whether each host has its password stored in the OS secure keychain.',
      inputSchema: {},
      outputSchema: ListHostsOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS
    },
    executeTool(() => deps.useCases.listHosts())
  )

  registerReadTools(server, deps.useCases)
  registerRunTools(server, deps.useCases)
  registerTransferTools(server, deps.useCases)

  return server
}
