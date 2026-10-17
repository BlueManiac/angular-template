import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vitest/config';
import TestServiceReporter from '@angular-template/watchtower/vitest';
import { snapshotInputs, type InputDefinition } from '@angular-template/watchtower';

export const vitestInputs: InputDefinition = {
  directories: ['src', 'packages/watchtower'],
  files: [
    'package.json',
    'eslint.config.mjs',
    'stylelint.config.json',
    'tsconfig.json',
    'tsconfig.app.json',
    'tsconfig.spec.json',
    'tsconfig.watchtower.json',
    'vite.config.ts',
    'vitest.config.ts',
    'vitest.browser.config.ts',
    'drizzle.config.ts',
    'watchtower.config.ts',
    'watchtower.config.spec.ts',
  ],
  accepts: file => file.startsWith('src/')
    ? !file.endsWith('.browser.spec.ts')
    : /\.(?:[cm]?[jt]sx?|json)$/.test(file),
};

export const vitestTsconfigs = [
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.spec.json',
  'tsconfig.watchtower.json',
  'packages/watchtower/tsconfig.json',
  'packages/watchtower/tsconfig.spec.json',
];
export const testInputSnapshot = (root = process.cwd()) => snapshotInputs(vitestInputs, root);

export default defineConfig({
  server: { watch: { ignored: ['**/.agent/**', '**/.watchtower/**'] } },
  test: {
    reporters: process.argv.includes('--watch') ? ['default', new TestServiceReporter({
      snapshot: testInputSnapshot,
      tsconfigs: vitestTsconfigs,
      incrementalFile: file => file.startsWith('src/') && !file.startsWith('src/test/'),
    })] : ['default'],
    projects: [
      {
        server: { watch: { ignored: ['**/.agent/**', '**/.watchtower/**'] } },
        test: {
          name: 'unit',
          environment: 'node',
          include: ['packages/watchtower/**/*.spec.ts', 'watchtower.config.spec.ts'],
          typecheck: { tsconfig: 'packages/watchtower/tsconfig.spec.json' },
        },
      },
      {
        plugins: [angular({ include: ['src/**/*.ts'], tsconfig: 'tsconfig.app.json' })],
        server: { watch: { ignored: ['**/.agent/**', '**/.watchtower/**'] } },
        test: {
          name: 'component',
          environment: 'happy-dom',
          setupFiles: ['./src/test/setup.ts'],
          include: ['src/**/*.spec.ts'],
          exclude: ['src/**/*.browser.spec.ts'],
        },
      },
    ],
  },
} as const);