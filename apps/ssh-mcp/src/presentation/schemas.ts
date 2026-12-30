import { z } from 'zod'

export const ListHostsOutputSchema = {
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

export const BaseRunInputSchema = {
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

export const RunWriteInputSchema = {
  ...BaseRunInputSchema,
  confirm: z
    .boolean()
    .describe('Must be true to execute a state-changing script on the target host.')
}

export const RunSshOutputSchema = {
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

export const ListDirInputSchema = {
  host: z
    .string()
    .min(1)
    .describe('Allowlisted host alias (call ssh_list_hosts to see configured hosts).'),
  path: z
    .string()
    .min(1)
    .describe('Full remote directory path (e.g. /var/log on Linux, C:/Logs or C:\\ on Windows).'),
  glob: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe(
      'Optional filename wildcard filter using * and ? (e.g. *.log or app-*.conf). Case-insensitive on Windows.'
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe('Maximum number of entries to return (default 100, range 1 to 500).'),
  sortBy: z
    .enum(['name', 'modified', 'size'])
    .optional()
    .describe(
      'Sort order: name (directories first, default), modified (newest first), or size (largest first).'
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(5)
    .max(90)
    .optional()
    .describe('Directory listing timeout in seconds (default 30, range 5 to 90).')
}

export const ListDirOutputSchema = {
  host: z.string(),
  os: z.enum(['windows', 'linux']),
  path: z.string(),
  totalMatched: z.number(),
  returned: z.number(),
  truncated: z.boolean(),
  entries: z.array(
    z.object({
      name: z.string(),
      type: z.enum(['file', 'directory', 'symlink', 'other']),
      size: z.number(),
      modifiedAt: z.string().optional()
    })
  ),
  durationMs: z.number()
}

export const ReadFileInputSchema = {
  host: z
    .string()
    .min(1)
    .describe('Allowlisted host alias (call ssh_list_hosts to see configured hosts).'),
  path: z
    .string()
    .min(1)
    .describe(
      'Full remote text file path (e.g. /var/log/app.log on Linux, C:/Logs/app.log on Windows).'
    ),
  fromLine: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('1-based starting line number (default 1). Do not combine with tail=true.'),
  lines: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe('Maximum number of lines to return (default 100, range 1 to 500).'),
  tail: z
    .boolean()
    .optional()
    .describe(
      'Set true to read the last N lines of a file or log instead of starting at fromLine.'
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(5)
    .max(90)
    .optional()
    .describe('Read timeout in seconds (default 30, range 5 to 90).')
}

export const ReadFileOutputSchema = {
  host: z.string(),
  os: z.enum(['windows', 'linux']),
  path: z.string(),
  mode: z.enum(['range', 'tail']),
  fromLine: z.number().optional(),
  toLine: z.number().optional(),
  linesReturned: z.number(),
  totalBytes: z.number(),
  hasMore: z.boolean(),
  truncated: z.boolean(),
  content: z.string(),
  durationMs: z.number()
}

export const DownloadFileInputSchema = {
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

export const UploadFileInputSchema = {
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

export const FileTransferOutputSchema = {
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
