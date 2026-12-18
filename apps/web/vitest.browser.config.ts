import angular from '@analogjs/vite-plugin-angular';
import { playwright } from '@vitest/browser-playwright';
import { configDefaults, defineConfig } from 'vitest/config';
import TestServiceReporter from '@angular-template/watchtower/vitest';
import { browserTestInputSnapshot } from './watchtower.inputs.ts';

export default defineConfig({
  plugins: [angular({ include: ['src/**/*.ts'], tsconfig: 'tsconfig.app.json' })],
  server: { watch: { ignored: ['**/.agent/**', '**/.watchtower/**'] } },
  optimizeDeps: {
    include: ['@angular/platform-browser', '@angular/router', '@analogjs/router'],
  },
  test: {
    name: 'browser',
    attachmentsDir: '.agent/vitest-attachments',
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, '**/src/styles.css'],
    reporters: process.argv.includes('--watch') ? ['default', new TestServiceReporter({
      serviceName: 'vitest-browser',
      snapshot: browserTestInputSnapshot,
      tsconfigs: ['tsconfig.json', 'tsconfig.app.json'],
      incrementalFile: file => file.startsWith('src/') && !file.startsWith('src/test/'),
    })] : ['default'],
    include: ['src/**/*.browser.spec.ts'],
    setupFiles: ['./src/styles.css', './src/test/browser-setup.ts'],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
  },
});