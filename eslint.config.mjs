import angular from 'angular-eslint';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';
import { fileURLToPath, URL } from 'node:url';

const sourceFiles = ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'];
const typescriptFiles = ['**/*.{ts,tsx,mts,cts}'];
const applicationTypescriptFiles = ['src/**/*.{ts,tsx,mts,cts}'];
const templateFiles = ['src/**/*.html'];

export default defineConfig([
  { languageOptions: { parserOptions: { tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)) } } },
  {
    ignores: ['dist/**', '.agent/**', '.bun/**', '.watchtower/**'],
  },
  {
    ...js.configs.recommended,
    files: sourceFiles,
  },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files: typescriptFiles,
  })),
  ...angular.configs.tsRecommended.map((config) => ({
    ...config,
    files: applicationTypescriptFiles,
  })),
  ...angular.configs.templateRecommended.map((config) => ({
    ...config,
    files: templateFiles,
  })),
  {
    files: applicationTypescriptFiles,
    processor: angular.processInlineTemplates,
  },
  {
    files: ['src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{
        group: ['**/watchtower', '**/watchtower/**', '@angular-template/watchtower', '@angular-template/watchtower/**'],
        message: 'Application source must not import Watchtower; integrate through tool configuration.',
      }] }],
    },
  },
  {
    files: ['packages/watchtower/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{
        group: ['**/src', '**/src/**'],
        message: 'Watchtower must not import application source.',
      }] }],
    },
  },
]);