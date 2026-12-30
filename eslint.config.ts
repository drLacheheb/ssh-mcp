import js from '@eslint/js'
import vitest from '@vitest/eslint-plugin'
import { defineConfig, globalIgnores } from 'eslint/config'
import simpleImportSort from 'eslint-plugin-simple-import-sort'
import tseslint from 'typescript-eslint'

import { testLength } from './test-length.config.ts'

const typeCheckedConfigs = [
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked
].map((config) => ({
  ...config,
  files: ['**/*.ts'],
  ignores: ['**/*.config.*', '**/*.d.ts']
}))

export default defineConfig(
  globalIgnores(['**/dist/**', '**/node_modules/**', '**/coverage/**', 'release/**']),
  js.configs.recommended,
  ...typeCheckedConfigs,
  {
    files: ['**/*.ts', '**/*.js', '**/*.mjs'],
    plugins: { 'simple-import-sort': simpleImportSort },
    rules: {
      eqeqeq: ['error', 'always'],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportNamespaceSpecifier',
          message: 'Namespace imports (import * as) are banned. Use explicit named imports instead.'
        }
      ],
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error'
    }
  },
  {
    files: ['**/*.ts'],
    ignores: ['**/*.config.*', '**/*.d.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-deprecated': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' }
      ],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } }
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ]
    }
  },
  {
    files: ['apps/**/*.ts', 'packages/**/*.ts', 'scripts/release/**/*.ts'],
    ignores: ['**/*.config.*', '**/*.d.ts'],
    rules: {
      complexity: ['error', 10],
      curly: ['error', 'all'],
      'max-classes-per-file': ['error', 1],
      'max-depth': ['error', 3],
      'max-lines': ['error', { max: 300, skipBlankLines: true, skipComments: true }],
      'max-params': ['error', 3],
      'no-console': ['error', { allow: ['info', 'warn', 'error'] }],
      'no-else-return': 'error',
      'no-nested-ternary': 'error',
      'no-param-reassign': 'error',
      'no-shadow': 'off',
      '@typescript-eslint/no-shadow': 'error'
    }
  },
  {
    files: ['apps/*/src/**/*.ts', 'packages/*/src/**/*.ts'],
    rules: {
      'max-lines-per-function': ['error', { max: 40, skipBlankLines: true, skipComments: true }]
    }
  },
  {
    files: ['apps/*/test/**/*.ts', 'packages/*/test/**/*.ts', 'scripts/release/**/*.ts'],
    plugins: { tests: { rules: { length: testLength } } },
    rules: { 'tests/length': 'error' }
  },
  {
    files: [
      'apps/*/test/unit/**/*.spec.ts',
      'apps/*/test/integration/**/*.spec.ts',
      'packages/*/test/unit/**/*.spec.ts'
    ],
    plugins: { vitest },
    rules: {
      'vitest/no-focused-tests': 'error',
      'vitest/no-disabled-tests': 'error',
      'vitest/no-identical-title': 'error',
      'vitest/valid-expect': 'error',
      'vitest/expect-expect': 'error',
      'vitest/no-conditional-expect': 'error'
    }
  },
  {
    files: ['apps/*/src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@ssh-mcp/mcp-kit',
              message:
                'MCP domain layer must stay pure and independent of SDK, SSH, disk, or outer layers.'
            }
          ],
          patterns: [
            {
              group: [
                '**/application/**',
                '**/infrastructure/**',
                '**/presentation/**',
                '**/container',
                '**/container.*',
                '@modelcontextprotocol/*',
                '@ssh-mcp/mcp-kit/build',
                '@ssh-mcp/mcp-kit/version',
                '@ssh-mcp/bash-core/ssh',
                '@ssh-mcp/keychain/keyring',
                '@ssh-mcp/powershell-core/ssh',
                '@ssh-mcp/ssh-core/cli',
                '@ssh-mcp/ssh-core/config',
                '@ssh-mcp/ssh-core/ssh',
                'node:fs',
                'node:fs/*',
                'node:path',
                'node:sqlite'
              ],
              message:
                'MCP domain layer must stay pure and independent of SDK, SSH, disk, or outer layers.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['apps/*/src/application/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@ssh-mcp/mcp-kit',
              message:
                'MCP application layer must depend on domain and ports, never SDK, SSH, disk, or infrastructure.'
            }
          ],
          patterns: [
            {
              group: [
                '**/infrastructure/**',
                '**/presentation/**',
                '**/container',
                '**/container.*',
                '@modelcontextprotocol/*',
                '@ssh-mcp/mcp-kit/build',
                '@ssh-mcp/mcp-kit/version',
                '@ssh-mcp/bash-core/ssh',
                '@ssh-mcp/keychain/keyring',
                '@ssh-mcp/powershell-core/ssh',
                '@ssh-mcp/ssh-core/cli',
                '@ssh-mcp/ssh-core/config',
                '@ssh-mcp/ssh-core/ssh',
                'node:fs',
                'node:fs/*',
                'node:path',
                'node:sqlite'
              ],
              message:
                'MCP application layer must depend on domain and ports, never SDK, SSH, disk, or infrastructure.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['apps/*/src/presentation/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '**/infrastructure/**',
                '**/container',
                '**/container.*',
                '@ssh-mcp/bash-core/ssh',
                '@ssh-mcp/keychain/keyring',
                '@ssh-mcp/powershell-core/ssh',
                '@ssh-mcp/ssh-core/cli',
                '@ssh-mcp/ssh-core/config',
                '@ssh-mcp/ssh-core/ssh',
                'node:fs',
                'node:fs/*',
                'node:sqlite',
                'node:crypto'
              ],
              message:
                'MCP presentation layer must delegate to application use cases, never infrastructure or I/O.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/mcp-kit/src/errors.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@modelcontextprotocol/*', 'node:*', 'esbuild'],
              message: 'Pure @ssh-mcp/mcp-kit/errors must stay free of SDK and Node APIs.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['**/*.config.*', '**/*.d.ts'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parser: tseslint.parser
    }
  },
  {
    files: ['**/*.d.ts'],
    rules: {
      'no-unused-vars': 'off'
    }
  }
)
