# `ssh-mcp`

Unified AST-guarded [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server monorepo for running PowerShell (Windows) and Bash (Linux) over SSH, backed by cross-platform OS keychain credentials (`@napi-rs/keyring`) and local Tree-sitter WASM validation.

## Workspace Layout

```text
ssh-mcp/
├── apps/
│   └── ssh-mcp/              # Unified SSH MCP server (@drlacheheb/ssh-mcp, bin: ssh-mcp)
├── packages/
│   ├── bash-core/            # @ssh-mcp/bash-core: tree-sitter-bash WASM AST validator + SSH runner
│   ├── keychain/             # @ssh-mcp/keychain: cross-platform OS keychain (@napi-rs/keyring)
│   ├── mcp-kit/              # @ssh-mcp/mcp-kit: domain errors, tool wrappers, annotations, bundler
│   ├── powershell-core/      # @ssh-mcp/powershell-core: tree-sitter-pwsh WASM AST validator + SSH runner
│   └── ssh-core/             # @ssh-mcp/ssh-core: ssh2 transport, keychain host CLI, secret redactor
├── docs/                     # Git commit guidelines
├── scripts/release/          # GitHub Release + local .tgz pack automation
├── .github/workflows/        # CI verification + GitHub Release asset publisher
├── eslint.config.ts          # Enforces Clean Code + Clean Architecture boundaries
├── test-length.config.ts     # Enforces 40-line helper / 60-line test limits
├── pnpm-workspace.yaml
└── package.json
```

## Quick Start

```bash
pnpm install
pnpm check
```

See [apps/ssh-mcp/README.md](apps/ssh-mcp/README.md) for OS keychain host setup (`ssh-mcp --add-host`) and zero-secret `mcp_config.json` configuration.

## Workspace Commands

| Command                             | Purpose                                                                    |
| :---------------------------------- | :------------------------------------------------------------------------- |
| `pnpm format` / `pnpm format:check` | Format or verify Prettier style across the monorepo                        |
| `pnpm typecheck`                    | Run `tsc --noEmit` in every package/app + root ESLint (`--max-warnings=0`) |
| `pnpm lint`                         | Run ESLint with Clean Code and Clean Architecture boundary enforcement     |
| `pnpm test`                         | Run Vitest suites across all `packages/*` and `apps/*` + release tests     |
| `pnpm test:automation`              | Run `node:test` suites for `scripts/release/`                              |
| `pnpm test:coverage`                | Run Vitest suites with V8 code coverage reports                            |
| `pnpm build`                        | Build standalone `dist/index.js` + `.wasm` bundle for `apps/ssh-mcp`       |
| `pnpm release:pack`                 | Build and pack `release/ssh-mcp.tgz` + `.sha256` locally                   |
| `pnpm release:npm`                  | Build and publish `@drlacheheb/ssh-mcp` to npm (supports `-- --staged`)    |
| `pnpm release:npm:dry-run`          | Build and dry-run npm publishing                                           |
| `pnpm check`                        | Full verification gate (`format:check`, `typecheck`, `test`, `build`)      |
