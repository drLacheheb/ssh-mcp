import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { DESTRUCTIVE_ANNOTATIONS, executeTool, READ_ONLY_ANNOTATIONS } from '@ssh-mcp/mcp-kit'
import { z } from 'zod'

import type { SshUseCases } from '../application/use-cases'

export interface SshMcpDependencies {
  readonly serverVersion?: string | undefined
  readonly useCases: SshUseCases
}

const SERVER_INSTRUCTIONS = [
  'Unified SSH MCP server for Windows (PowerShell) and Linux (Bash) using OS keychain credentials (no .env or config passwords).',
  '1. Call ssh_list_hosts first to inspect configured host aliases, target OS, shell (powershell or bash), and keychain readiness.',
  '2. Prefer ssh_run_readonly for diagnostics. On Linux, pass sudo=true instead of writing sudo inside the script.',
  '3. Use ssh_run_write only for explicit state-changing tasks after confirming intent with the user (requires confirm=true).',
  '4. Use ssh_download_file to fetch remote files over SFTP and ssh_upload_file (requires confirm=true) to upload local files; both require full paths and refuse to overwrite unless overwrite=true.',
  '5. Sessions are stateless (cd does not persist between calls) and non-interactive (avoid -f/--follow, prompts, or unbounded logs; use head/tail/Select-Object -First).'
].join('\n')

const FILE_DOWNLOAD_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false
} as const

const ListHostsOutputSchema = {
  hosts: z.array(
    z.object({
      alias: z.string(),
      os: z.enum(['windows', 'linux']),
      shell: z.enum(['powershell', 'bash']),
      host: z.string(),
      port: z.number(),
      username: z.string(),
      keychainReady: z.boolean(),
      storeHint: z.string().optional(),
      description: z.string().optional()
    })
  )
}

const BaseRunInputSchema = {
  host: z
    .string()
    .min(1)
    .describe('Allowlisted host alias (call ssh_list_hosts to see configured hosts and shells).'),
  script: z
    .string()
    .min(1)
    .max(8_000)
    .describe(
      'Command or script matching the host shell (PowerShell on Windows, Bash on Linux). Stateless per call; use full paths or chain commands.'
    ),
  sudo: z
    .boolean()
    .optional()
    .describe(
      'Linux only (do not write sudo inside script). Runs via sudo -S using the stored OS keychain password over stdin.'
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(5)
    .max(90)
    .optional()
    .describe('Execution timeout in seconds (default 30, range 5 to 90).')
}

const RunWriteInputSchema = {
  ...BaseRunInputSchema,
  confirm: z
    .boolean()
    .describe('Must be true to execute a state-changing script on the target host.')
}

const RunSshOutputSchema = {
  host: z.string(),
  os: z.enum(['windows', 'linux']),
  shell: z.enum(['powershell', 'bash']),
  mode: z.enum(['read', 'write']),
  sudo: z.boolean(),
  exitCode: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  durationMs: z.number(),
  truncated: z.boolean()
}

const DownloadFileInputSchema = {
  host: z
    .string()
    .min(1)
    .describe('Allowlisted host alias (call ssh_list_hosts to see configured hosts).'),
  remotePath: z
    .string()
    .min(1)
    .describe(
      'Full file path on the remote host (e.g. /var/log/app.log on Linux, C:/Logs/app.log on Windows).'
    ),
  localPath: z
    .string()
    .min(1)
    .describe(
      'Full destination file path on this local machine (e.g. /tmp/app.log). Parent directories are created automatically.'
    ),
  overwrite: z
    .boolean()
    .optional()
    .describe('Set true to replace an existing local file (default false).'),
  timeoutSeconds: z
    .number()
    .int()
    .min(5)
    .max(300)
    .optional()
    .describe('Transfer timeout in seconds (default 60, range 5 to 300).')
}

const UploadFileInputSchema = {
  host: z
    .string()
    .min(1)
    .describe('Allowlisted host alias (call ssh_list_hosts to see configured hosts).'),
  localPath: z
    .string()
    .min(1)
    .describe('Full path to an existing regular file on this local machine.'),
  remotePath: z
    .string()
    .min(1)
    .describe(
      'Full destination file path on the remote host (e.g. /tmp/app.conf on Linux, C:/Temp/app.conf on Windows). Remote parent directory must exist.'
    ),
  overwrite: z
    .boolean()
    .optional()
    .describe('Set true to replace an existing remote file (default false).'),
  confirm: z.boolean().describe('Must be true to upload a file to the target host.'),
  timeoutSeconds: z
    .number()
    .int()
    .min(5)
    .max(300)
    .optional()
    .describe('Transfer timeout in seconds (default 60, range 5 to 300).')
}

const FileTransferOutputSchema = {
  host: z.string(),
  os: z.enum(['windows', 'linux']),
  direction: z.enum(['download', 'upload']),
  remotePath: z.string(),
  localPath: z.string(),
  bytes: z.number(),
  sha256: z.string(),
  overwritten: z.boolean(),
  durationMs: z.number()
}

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

  registerRunTools(server, deps.useCases)
  registerTransferTools(server, deps.useCases)

  return server
}
