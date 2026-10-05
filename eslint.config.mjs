import angular from 'angular-eslint';
import js from '@eslint/js';
import { plugin as shadcn } from '@shadcn/lint';
import tailwindcss from 'eslint-plugin-tailwindcss';
import tsParser from '@typescript-eslint/parser';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';

const sourceFiles = ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'];
const typescriptFiles = ['**/*.{ts,tsx,mts,cts}'];
const templateFiles = ['**/*.html'];

export default defineConfig([
  {
    ignores: ['dist/**'],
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
    files: typescriptFiles,
  })),
  ...angular.configs.templateRecommended.map((config) => ({
    ...config,
    files: templateFiles,
  })),
  {
    files: typescriptFiles,
    processor: angular.processInlineTemplates,
  },
  {
    files: sourceFiles,
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { shadcn },
    rules: {
      'shadcn/no-restyle': ['error', { allow: ['layout'] }],
      'shadcn/no-raw-colors': 'error',
      'shadcn/no-arbitrary-values': ['error', { allow: ['layout'] }],
      'shadcn/no-inline-styles': 'error',
      'shadcn/require-static-classes': 'error',
      'shadcn/no-unknown-classes': 'warn',
    },
  },
  {
    files: ['**/*.html'],
    languageOptions: {
      parser: angular.templateParser,
    },
    plugins: { tailwindcss },
    settings: {
      tailwindcss: {
        cssConfigPath: './src/styles.css',
      },
    },
    rules: {
      'tailwindcss/no-unnecessary-arbitrary-value': 'error',
    },
  },
]);