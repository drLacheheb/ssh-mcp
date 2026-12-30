import type {
  ISshFileTransfer,
  SftpDirEntry,
  SftpListDirSort,
  SshExecResult,
  SshHostProfile,
  SshHostStatus,
  SshShellKind,
  SshTargetOs
} from '@ssh-mcp/ssh-core'

export interface ShellRunRequest {
  readonly profile: SshHostProfile
  readonly script: string
  readonly mode: 'read' | 'write'
  readonly sudo: boolean
  readonly timeoutMs: number
}

export interface IShellStrategy {
  readonly shell: SshShellKind
  readonly label: string
  readonly supportsSudo: boolean
  validate(script: string, mode: 'read' | 'write'): Promise<string>
  execute(request: ShellRunRequest): Promise<SshExecResult>
}

export interface ListHostsOutput {
  readonly hosts: readonly SshHostStatus[]
}

export interface RunReadOnlyInput {
  readonly host: string
  readonly script: string
  readonly sudo?: boolean | undefined
  readonly timeoutSeconds?: number | undefined
}

export interface RunWriteInput extends RunReadOnlyInput {
  readonly confirm: boolean
}

export interface RunSshOutput {
  readonly host: string
  readonly os: SshTargetOs
  readonly shell: SshShellKind
  readonly mode: 'read' | 'write'
  readonly sudo: boolean
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly truncated: boolean
}

export interface DownloadFileInput {
  readonly host: string
  readonly remotePath: string
  readonly localPath: string
  readonly overwrite?: boolean | undefined
  readonly timeoutSeconds?: number | undefined
}

export interface UploadFileInput extends DownloadFileInput {
  readonly confirm: boolean
}

export interface FileTransferOutput {
  readonly host: string
  readonly os: SshTargetOs
  readonly direction: 'download' | 'upload'
  readonly remotePath: string
  readonly localPath: string
  readonly bytes: number
  readonly sha256: string
  readonly overwritten: boolean
  readonly durationMs: number
}

export interface ReadFileInput {
  readonly host: string
  readonly path: string
  readonly fromLine?: number | undefined
  readonly lines?: number | undefined
  readonly tail?: boolean | undefined
  readonly timeoutSeconds?: number | undefined
}

export interface ReadFileOutput {
  readonly host: string
  readonly os: SshTargetOs
  readonly path: string
  readonly mode: 'range' | 'tail'
  readonly fromLine?: number | undefined
  readonly toLine?: number | undefined
  readonly linesReturned: number
  readonly totalBytes: number
  readonly hasMore: boolean
  readonly truncated: boolean
  readonly content: string
  readonly durationMs: number
}

export interface ListDirInput {
  readonly host: string
  readonly path: string
  readonly glob?: string | undefined
  readonly limit?: number | undefined
  readonly sortBy?: SftpListDirSort | undefined
  readonly timeoutSeconds?: number | undefined
}

export interface ListDirOutput {
  readonly host: string
  readonly os: SshTargetOs
  readonly path: string
  readonly totalMatched: number
  readonly returned: number
  readonly truncated: boolean
  readonly entries: readonly SftpDirEntry[]
  readonly durationMs: number
}

export interface SshUseCases {
  listHosts(): Promise<ListHostsOutput>
  runReadOnly(input: RunReadOnlyInput): Promise<RunSshOutput>
  runWrite(input: RunWriteInput): Promise<RunSshOutput>
  downloadFile(input: DownloadFileInput): Promise<FileTransferOutput>
  uploadFile(input: UploadFileInput): Promise<FileTransferOutput>
  readFile(input: ReadFileInput): Promise<ReadFileOutput>
  listDir(input: ListDirInput): Promise<ListDirOutput>
}

export interface SshUseCasesDeps {
  readonly getHosts: () => Promise<readonly SshHostProfile[]>
  readonly hasKeychainPassword: (profile: SshHostProfile) => Promise<boolean>
  readonly strategies: Readonly<Record<SshTargetOs, IShellStrategy>>
  readonly fileTransfer: ISshFileTransfer
}
