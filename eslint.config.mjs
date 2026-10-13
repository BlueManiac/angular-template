import angular from 'angular-eslint';
import js from '@eslint/js';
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
]);