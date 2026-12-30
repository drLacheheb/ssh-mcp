<div align="center">

# @drlacheheb/ssh-mcp

**Safe SSH MCP server for Windows and Linux, with passwords stored in your OS keychain.**

[![npm](https://img.shields.io/npm/v/%40drlacheheb%2Fssh-mcp?logo=npm&logoColor=white&color=CB3837)](https://www.npmjs.com/package/@drlacheheb/ssh-mcp)
[![CI](https://github.com/drLacheheb/ssh-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/drLacheheb/ssh-mcp/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Platforms](https://img.shields.io/badge/Platforms-Linux%20%7C%20Windows%20%7C%20macOS-334155)](#platform-support)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/drLacheheb/ssh-mcp/blob/main/LICENSE)

</div>

---

**ssh-mcp** (`@drlacheheb/ssh-mcp`) lets AI assistants run commands on your **Windows** and **Linux** servers over SSH without putting passwords in config files. Before any read-only command runs, it parses the script locally (using Tree-sitter) to make sure it only reads data and cannot modify your server. Commands that change state live in a separate tool that requires confirmation.

## Quick Start

Requires **Node.js >= 22** on Linux, macOS, or Windows.

```bash
# 1. Install
npm install -g @drlacheheb/ssh-mcp

# 2. Add a Windows or Linux host (saved in your OS keychain)
ssh-mcp --add-host
```

Add it to your MCP client config (no passwords or env vars needed):

```json
{
  "mcpServers": {
    "ssh": {
      "command": "ssh-mcp"
    }
  }
}
```

### Other Setup Options

```bash
# Claude Code
claude mcp add ssh -- ssh-mcp

# VS Code
code --add-mcp '{"name":"ssh","command":"ssh-mcp"}'

# Install directly from GitHub Releases (latest)
npm install -g https://github.com/drLacheheb/ssh-mcp/releases/latest/download/ssh-mcp.tgz
```

Or run with `npx` without installing globally:

```json
{
  "mcpServers": {
    "ssh": {
      "command": "npx",
      "args": ["-y", "@drlacheheb/ssh-mcp"]
    }
  }
}
```

## Features

- **Real Read-Only Safety Checks**
  - Parses every read-only script locally before connecting, so blocked commands never reach your server.
  - **Windows (PowerShell):** Allows read-only cmdlets (`Get-*`, `Test-*`, `Select-*`, etc.) and blocks writes, file redirection, `.NET` calls, and dynamic command execution.
  - **Linux (Bash):** Checks full pipelines, subshells, file redirects, and subcommands for common tools like `docker`, `systemctl`, `git`, `ip`, `find`, `sed`, and `awk`.
- **Passwords Stay in Your OS Keychain**
  - Saves host details and passwords in **Windows Credential Manager**, **macOS Keychain**, or **Linux Secret Service**. No plaintext passwords in `mcp_config.json` or `.env` files.
  - Changes from `--add-host` or `--edit-host` apply on the very next command without restarting your MCP client.
- **Windows and Linux in One Server**
  - Routes commands automatically based on each host's OS: PowerShell on Windows (with proper UTF-8 encoding) and Bash on Linux.
  - Supports `sudo` on Linux by passing your keychain password safely over stdin so it never shows up in logs or command history.
- **Strict Host List and Output Protection**
  - Only connects to hosts you explicitly added; the AI cannot connect to random IP addresses.
  - Keeps read-only and write tools separate, trims oversized output, and strips passwords if they ever appear in command output.
- **SFTP Directory Browsing, File Reading, Download, and Upload**
  - Lists remote directories (`ssh_list_dir`, with wildcard `glob`, `sortBy`, and `limit`) and reads bounded line ranges or log tails (`ssh_read_file`) on both Windows and Linux without shell quoting issues.
  - Downloads remote files and uploads local files over SFTP with SHA-256 verification.
  - Requires full paths, blocks `..` traversal, refuses to overwrite existing files unless `overwrite: true`, enforces a 50 MB transfer cap by default, and requires `confirm: true` for uploads.

## Platform Support

### Where You Run `ssh-mcp`

| Client OS   | Keychain Used                                           |
| :---------- | :------------------------------------------------------ |
| **Linux**   | Secret Service (KDE Wallet, GNOME Keyring, `libsecret`) |
| **Windows** | Windows Credential Manager                              |
| **macOS**   | macOS Keychain                                          |

### Servers You Can Connect To

| Target Server | Shell      | Read-Only Parser   | Admin Access           |
| :------------ | :--------- | :----------------- | :--------------------- |
| **Windows**   | PowerShell | `tree-sitter-pwsh` | Run as configured user |
| **Linux**     | Bash       | `tree-sitter-bash` | Optional `sudo: true`  |

## MCP Tools

| Tool                | Type      | Inputs                                                                                 | What It Does                                                                 |
| :------------------ | :-------- | :------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------- |
| `ssh_list_hosts`    | Read-only | _(none)_                                                                               | Lists your saved hosts, their OS, and whether each password is ready.        |
| `ssh_list_dir`      | Read-only | `host`, `path`, `glob?`, `limit?`, `sortBy?`, `timeoutSeconds?`                        | Lists a remote Windows or Linux directory over SFTP with filtering/sorting.  |
| `ssh_read_file`     | Read-only | `host`, `path`, `fromLine?`, `lines?`, `tail?`, `timeoutSeconds?`                      | Reads a bounded line range or log tail over SFTP on Windows or Linux.        |
| `ssh_run_readonly`  | Read-only | `host`, `script`, `sudo?`, `timeoutSeconds?`                                           | Checks that the script is read-only, then runs it over SSH.                  |
| `ssh_run_write`     | Write     | `host`, `script`, `confirm` (`true`), `sudo?`, `timeoutSeconds?`                       | Runs state-changing commands when `confirm: true` is passed.                 |
| `ssh_download_file` | SFTP      | `host`, `remotePath`, `localPath`, `overwrite?`, `timeoutSeconds?`                     | Downloads a remote file over SFTP to a local path with SHA-256 verification. |
| `ssh_upload_file`   | Write     | `host`, `localPath`, `remotePath`, `confirm` (`true`), `overwrite?`, `timeoutSeconds?` | Uploads a local file over SFTP when `confirm: true` is passed.               |

`sudo` is Linux-only. Command, `ssh_list_dir`, and `ssh_read_file` `timeoutSeconds` defaults to `30` (range `5` to `90`); SFTP download/upload `timeoutSeconds` defaults to `60` (range `5` to `300`).

### Example

```text
# Windows host
ssh_run_readonly(host: "win-01", script: "Get-Service Spooler")
  -> Allowed

ssh_run_readonly(host: "win-01", script: "Stop-Service Spooler")
  -> Blocked before connecting: Stop-Service is not read-only

# Linux host
ssh_run_readonly(host: "linux-01", script: "docker ps --format table")
  -> Allowed

ssh_run_readonly(host: "linux-01", script: "rm -rf /tmp/cache")
  -> Blocked before connecting: rm is not allowed in read-only mode
```

## CLI Commands

Run `ssh-mcp` with no flags to start the MCP server, or manage saved hosts from your terminal:

```text
--add-host                 Add or update a host and password in your OS keychain
--edit-host <alias>        Edit a saved host (press Enter to keep current values)
--list-hosts               List saved hosts and keychain status
--test-host <alias>        Test SSH login and keychain password for a host
--set-password <alias>     Change the saved password for a host
--remove-host <alias>      Remove a host and its password
--delete-password <alias>  Remove only the password for a host
-v, --version              Print version
-h, --help                 Show help
```

### Optional Environment Variables

Passwords always come from your OS keychain, but you can override the host list or limits with environment variables if needed:

| Variable                 | Default    | Purpose                                              |
| :----------------------- | :--------- | :--------------------------------------------------- |
| `SSH_HOSTS_FILE`         | unset      | Path to a JSON file with host entries                |
| `SSH_HOSTS_JSON`         | unset      | Inline JSON array of host entries (overrides file)   |
| `SSH_KEYCHAIN_SERVICE`   | `ssh-mcp`  | Custom keychain service name                         |
| `SSH_CONNECT_TIMEOUT_MS` | `10000`    | SSH connection timeout in ms                         |
| `SSH_MAX_OUTPUT_BYTES`   | `16384`    | Max output bytes returned before trimming            |
| `SSH_MAX_TRANSFER_BYTES` | `52428800` | Max SFTP file transfer size in bytes (default 50 MB) |

## Current Limits

- Uses OS keychain passwords (SSH private keys, `ssh-agent`, and jump hosts are not supported yet).
- Runs one stateless command per call (no persistent interactive shell yet).

## License

`ssh-mcp` is licensed under the **MIT License**. See [LICENSE](https://github.com/drLacheheb/ssh-mcp/blob/main/LICENSE) on [GitHub](https://github.com/drLacheheb/ssh-mcp) for details.
