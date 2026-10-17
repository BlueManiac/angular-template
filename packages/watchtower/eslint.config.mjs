import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig([
  { languageOptions: { parserOptions: { tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)) } } },
  { ignores: ['.agent/**', '.watchtower/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{
        group: ['**/src', '**/src/**'],
        message: 'Watchtower must not import application source.',
      }] }],
    },
  },
]);
