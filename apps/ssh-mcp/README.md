# `ssh-mcp`

Unified AST-guarded SSH MCP server for Windows (PowerShell) and Linux (Bash) backed by `@ssh-mcp/powershell-core`, `@ssh-mcp/bash-core`, `@ssh-mcp/ssh-core` (`ssh2`), and `@ssh-mcp/keychain` (`@napi-rs/keyring`, wrapping Rust `keyring-rs`).

- **Zero config files or secrets in `mcp_config.json`:** SSH host profiles (alias, OS, host, port, username) and passwords are stored in your OS secure keychain (Windows Credential Manager, macOS Keychain, or Linux Secret Service such as KDE Wallet or GNOME Keyring).
- **Automatic OS routing & hot-reload:** `ssh_list_hosts`, `ssh_run_readonly`, and `ssh_run_write` reload hosts live from the OS keychain on every call and automatically validate and run PowerShell (`tree-sitter-pwsh`) for Windows hosts and Bash (`tree-sitter-bash`) for Linux hosts.
- **Read-only, confirmed write, and optional Linux `sudo`:** `ssh_run_readonly` validates scripts locally before SSH connects; `ssh_run_write` checks syntax locally, carries `destructiveHint: true`, and requires `confirm: true`. On Linux hosts, pass `sudo: true` to pipe the stored keychain password strictly over stdin to `sudo -S`.

## 1. Install (npm or GitHub Releases)

Requires **Node.js `>= 22`** on Linux, macOS, or Windows.

From npm:

```bash
npm install -g @drlacheheb/ssh-mcp
```

Or from GitHub Releases (always points to the latest release):

```bash
npm install -g https://github.com/drLacheheb/ssh-mcp/releases/latest/download/ssh-mcp.tgz
```

## 2. Add Hosts Once in Your OS Keychain

Works identically on Linux, macOS, and Windows (prompts for alias, OS, host, port, username, optional description, and hidden password):

```bash
ssh-mcp --add-host
```

Manage stored hosts and passwords anytime (changes apply immediately with no MCP restart):

```bash
ssh-mcp --list-hosts
ssh-mcp --edit-host <alias>
ssh-mcp --set-password <alias>
ssh-mcp --remove-host <alias>
ssh-mcp --help
```

## 3. MCP Client Configuration (Zero Env Vars or Secrets)

```json
{
  "mcpServers": {
    "ssh": {
      "command": "ssh-mcp"
    }
  }
}
```

> Optional automation override: if `SSH_HOSTS_FILE` or `SSH_HOSTS_JSON` is set in `env`, it overrides the keychain host list while passwords are still read from the OS keychain.

## Tools

| Tool               | Mode      | Description                                                                                         |
| :----------------- | :-------- | :-------------------------------------------------------------------------------------------------- |
| `ssh_list_hosts`   | Read-only | Lists configured Windows and Linux SSH hosts, shell kind (`powershell`/`bash`), and keychain state. |
| `ssh_run_readonly` | Read-only | Validates scripts locally as read-only (`tree-sitter-pwsh` or `tree-sitter-bash`) and executes.     |
| `ssh_run_write`    | Write     | Validates syntax locally and executes state-changing scripts when `confirm=true`.                   |

## Local Build & Release

```bash
pnpm --filter @drlacheheb/ssh-mcp build
```

Publish a new release (attaches `ssh-mcp.tgz` to GitHub Releases and stages `@drlacheheb/ssh-mcp` to npm via OIDC Trusted Publishing for 2FA approval):

```bash
git tag v0.1.1
git push origin main v0.1.1
gh release create v0.1.1 --title v0.1.1 --latest --notes "Release summary"
```

After CI finishes, approve the staged npm version on npmjs.com (or run `npm stage list` and `npm stage approve <stage-id>`).
