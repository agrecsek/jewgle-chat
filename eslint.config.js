import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['dist', 'node_modules'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['tests/**/*.mjs'], languageOptions: { globals: { DataTransfer: 'readonly', File: 'readonly', ClipboardEvent: 'readonly', DragEvent: 'readonly', localStorage: 'readonly', atob: 'readonly', Buffer: 'readonly', URL: 'readonly', process: 'readonly', fetch: 'readonly', FormData: 'readonly', Blob: 'readonly', Response: 'readonly', crypto: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' } } },
)
