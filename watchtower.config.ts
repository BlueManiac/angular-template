import { defineConfig } from './watchtower';
import { eslintPlugin } from './watchtower/plugins/eslint';
import { stylelintPlugin } from './watchtower/plugins/stylelint';
import { typecheckPlugin } from './watchtower/plugins/typecheck';
import { reportBrowserObservations } from './watchtower/plugins-vite/client/browser-status';
import { viteInputSnapshot } from './vite.config';
import { testInputSnapshot } from './vitest.config';

const toolingFiles = [
  'watchtower.config.ts',
  'watchtower/core/input-revisions.ts',
  'watchtower/core/service-storage.ts',
  'watchtower/index.ts',
  'watchtower/core/types.ts',
  'watchtower/core/runner.ts',
  'watchtower/core/launcher.ts',
  'watchtower/cli.ts',
  'watchtower/core/service-health.ts',
];

export default defineConfig({
  statusReporters: [reportBrowserObservations],
  plugins: [
    typecheckPlugin({
      tsconfig: [
        'tsconfig.json',
        'tsconfig.watchtower.json',
      ],
      inputs: {
        directories: ['src', 'watchtower'],
        files: [
          ...toolingFiles,
          'watchtower/plugins/typecheck.ts',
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
        directories: ['src', 'watchtower', 'scripts'],
        files: [
          ...toolingFiles,
          'watchtower/plugins/eslint.ts',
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