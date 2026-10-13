import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vitest/config';
import TestServiceReporter from './watchtower/plugins-vitest/reporter';
import { snapshotInputs, type InputDefinition } from './watchtower/core/input-revisions';

export const vitestInputs: InputDefinition = {
  directories: ['src', 'watchtower'],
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
  'watchtower/tsconfig.spec.json',
];
export const testInputSnapshot = (root = process.cwd()) => snapshotInputs(vitestInputs, root);

export default defineConfig({
  plugins: [angular({ include: ['src/**/*.ts'], tsconfig: 'tsconfig.app.json' })],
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
          include: ['watchtower/**/*.spec.ts'],
          typecheck: { tsconfig: 'watchtower/tsconfig.spec.json' },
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