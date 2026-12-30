import { createRequire } from 'node:module'

import { buildMcpBundle } from '@ssh-mcp/mcp-kit/build'

const pwshPkgRequire = createRequire(
  new URL('../../packages/powershell-core/package.json', import.meta.url)
)
const bashPkgRequire = createRequire(
  new URL('../../packages/bash-core/package.json', import.meta.url)
)

await buildMcpBundle({
  appRoot: import.meta.dirname,
  external: ['cpu-features', '@napi-rs/keyring'],
  copyAssets: [
    {
      from: pwshPkgRequire.resolve('web-tree-sitter/web-tree-sitter.wasm'),
      to: 'web-tree-sitter.wasm'
    },
    {
      from: pwshPkgRequire.resolve('tree-sitter-pwsh/tree-sitter-powershell.wasm'),
      to: 'tree-sitter-powershell.wasm'
    },
    {
      from: bashPkgRequire.resolve('tree-sitter-bash/tree-sitter-bash.wasm'),
      to: 'tree-sitter-bash.wasm'
    }
  ]
})
