import { defineConfig } from '@angular-template/watchtower';
import { eslintPlugin } from '@angular-template/watchtower/plugins/eslint';
import { stylelintPlugin } from '@angular-template/watchtower/plugins/stylelint';
import { typecheckPlugin } from '@angular-template/watchtower/plugins/typecheck';
import { reportBrowserObservations } from '@angular-template/watchtower/vite/browser-status';
import { viteInputSnapshot } from './vite.config';
import { testInputSnapshot } from './vitest.config';
import { browserTestInputSnapshot } from './vitest.browser.config';

const toolingFiles = [
  'watchtower.config.ts',
  'package.json',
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
        directories: ['src'],
        files: [
          ...toolingFiles,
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
        directories: ['src'],
        files: [
          ...toolingFiles,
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
    { name: 'vite', command: ['bun', 'run', 'dev'], snapshot: viteInputSnapshot },
    { name: 'vitest', command: ['bun', 'run', 'test:watch'], snapshot: testInputSnapshot },
    { name: 'vitest-browser', command: ['bun', 'run', 'test:browser:watch'], snapshot: browserTestInputSnapshot, autoStart: false },
  ],
  debounceMs: 150,
});