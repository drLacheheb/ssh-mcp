import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { Language, Parser, type Tree } from 'web-tree-sitter'

const require = createRequire(import.meta.url)
const PARSER_INIT_KEY = Symbol.for('ssh-mcp.web-tree-sitter.init')

let languagePromise: Promise<Language> | undefined

function loadWasmBytes(bundledFileName: string, packageSpecifier: string): Uint8Array {
  const localUrl = new URL(`./${bundledFileName}`, import.meta.url)
  const localPath = fileURLToPath(localUrl)
  if (existsSync(localPath)) {
    return readFileSync(localPath)
  }
  const resolved = require.resolve(packageSpecifier)
  return readFileSync(resolved)
}

function ensureTreeSitterInitialized(): Promise<void> {
  const existing = Reflect.get(Parser, PARSER_INIT_KEY) as Promise<void> | undefined
  if (existing) {
    return existing
  }
  const runtimeWasm = loadWasmBytes('web-tree-sitter.wasm', 'web-tree-sitter/web-tree-sitter.wasm')
  const initPromise = Parser.init({ wasmBinary: runtimeWasm })
  Reflect.set(Parser, PARSER_INIT_KEY, initPromise)
  return initPromise
}

async function initBashLanguage(): Promise<Language> {
  await ensureTreeSitterInitialized()
  const grammarWasm = loadWasmBytes(
    'tree-sitter-bash.wasm',
    'tree-sitter-bash/tree-sitter-bash.wasm'
  )
  return Language.load(grammarWasm)
}

function getBashLanguage(): Promise<Language> {
  languagePromise ??= initBashLanguage()
  return languagePromise
}

export async function parseBash(script: string): Promise<Tree> {
  const language = await getBashLanguage()
  const parser = new Parser()
  try {
    parser.setLanguage(language)
    const tree = parser.parse(script)
    if (!tree) {
      throw new Error('Tree-sitter failed to produce a Bash syntax tree.')
    }
    return tree
  } finally {
    parser.delete()
  }
}
