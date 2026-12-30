export type SshTargetOs = 'windows' | 'linux'

export interface SshHostProfile {
  readonly alias: string
  readonly host: string
  readonly port: number
  readonly username: string
  readonly os: SshTargetOs
  readonly keychainService: string
  readonly description?: string | undefined
}

export interface SshExecOptions {
  readonly command: string
  readonly stdin?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly maxOutputBytes?: number | undefined
}

export interface SshExecResult {
  readonly hostAlias: string
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly truncated: boolean
}

export interface ISshTransport {
  exec(profile: SshHostProfile, options: SshExecOptions): Promise<SshExecResult>
}

export interface SftpTransferOptions {
  readonly remotePath: string
  readonly localPath: string
  readonly overwrite?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly maxTransferBytes?: number | undefined
}

export interface SftpTransferResult {
  readonly hostAlias: string
  readonly remotePath: string
  readonly localPath: string
  readonly bytes: number
  readonly sha256: string
  readonly overwritten: boolean
  readonly durationMs: number
}

export interface SftpReadFileOptions {
  readonly remotePath: string
  readonly fromLine?: number | undefined
  readonly lines?: number | undefined
  readonly tail?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly maxOutputBytes?: number | undefined
}

export interface SftpReadFileResult {
  readonly hostAlias: string
  readonly remotePath: string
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

export type SftpDirEntryType = 'file' | 'directory' | 'symlink' | 'other'

export type SftpListDirSort = 'name' | 'modified' | 'size'

export interface SftpDirEntry {
  readonly name: string
  readonly type: SftpDirEntryType
  readonly size: number
  readonly modifiedAt?: string | undefined
}

export interface SftpListDirOptions {
  readonly remotePath: string
  readonly glob?: string | undefined
  readonly limit?: number | undefined
  readonly sortBy?: SftpListDirSort | undefined
  readonly timeoutMs?: number | undefined
}

export interface SftpListDirResult {
  readonly hostAlias: string
  readonly remotePath: string
  readonly totalMatched: number
  readonly returned: number
  readonly truncated: boolean
  readonly entries: readonly SftpDirEntry[]
  readonly durationMs: number
}

export interface ISshFileTransfer {
  downloadFile(profile: SshHostProfile, options: SftpTransferOptions): Promise<SftpTransferResult>
  uploadFile(profile: SshHostProfile, options: SftpTransferOptions): Promise<SftpTransferResult>
  readFile(profile: SshHostProfile, options: SftpReadFileOptions): Promise<SftpReadFileResult>
  listDir(profile: SshHostProfile, options: SftpListDirOptions): Promise<SftpListDirResult>
}
