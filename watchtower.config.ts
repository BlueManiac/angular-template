import { defineConfig } from '@angular-template/watchtower';
import { eslintPlugin } from '@angular-template/watchtower/plugins/eslint';
import { stylelintPlugin } from '@angular-template/watchtower/plugins/stylelint';
import { typecheckPlugin } from '@angular-template/watchtower/plugins/typecheck';
import { reportBrowserObservations } from '@angular-template/watchtower/vite/browser-status';
import { viteInputSnapshot } from './vite.config';
import { testInputSnapshot } from './vitest.config';

const toolingFiles = [
  'watchtower.config.ts',
  'package.json',
  'packages/watchtower/package.json',
  'packages/watchtower/tsconfig.json',
  'packages/watchtower/tsconfig.spec.json',
  'packages/watchtower/core/input-revisions.ts',
  'packages/watchtower/core/service-storage.ts',
  'packages/watchtower/index.ts',
  'packages/watchtower/core/types.ts',
  'packages/watchtower/core/runner.ts',
  'packages/watchtower/core/launcher.ts',
  'packages/watchtower/cli.ts',
  'packages/watchtower/core/service-health.ts',
];

export default defineConfig({
  statusReporters: [reportBrowserObservations],
  plugins: [
    typecheckPlugin({
      tsconfig: [
        'tsconfig.json',
        'tsconfig.watchtower.json',
        'packages/watchtower/tsconfig.json',
        'packages/watchtower/tsconfig.spec.json',
      ],
      inputs: {
        directories: ['src', 'packages/watchtower'],
        files: [
          ...toolingFiles,
          'packages/watchtower/plugins/typecheck.ts',
          'tsconfig.json',
          'tsconfig.app.json',
          'tsconfig.spec.json',
          'tsconfig.watchtower.json',
          'vite.config.ts',
          'vitest.config.ts',
          'vitest.browser.config.ts',
          'drizzle.config.ts',
        ],
        accepts: file => file.endsWith('.ts') && !file.endsWith('.spec.ts'),
      },
    }),
    eslintPlugin({
      inputs: {
        directories: ['src', 'packages/watchtower', 'scripts'],
        files: [
          ...toolingFiles,
          'packages/watchtower/plugins/eslint.ts',
          'packages/watchtower/eslint.config.mjs',
          'package.json',
          'eslint.config.mjs',
          'tsconfig.json',
          'tsconfig.app.json',
          'tsconfig.spec.json',
          'tsconfig.watchtower.json',
          'vite.config.ts',
          'vitest.config.ts',
          'vitest.browser.config.ts',
          'drizzle.config.ts',
        ],
        accepts: file => /\.(?:[cm]?[jt]sx?|html)$/.test(file),
      },
    }),
    stylelintPlugin({
      configFile: 'stylelint.config.json',
      files: 'src/**/*.css',
      inputs: {
        directories: ['src'],
        files: [
          'package.json',
          'stylelint.config.json',
          'watchtower.config.ts',
        ],
        accepts: file => file.endsWith('.css'),
      },
    }),
  ],
  externalServices: [
    { name: 'vite-server', command: ['bun', 'run', 'dev'], snapshot: viteInputSnapshot },
    { name: 'vitest', command: ['bun', 'run', 'test:watch'], snapshot: testInputSnapshot },
  ],
  debounceMs: 150,
});