import angular from '@analogjs/vite-plugin-angular';
import { preview } from '@vitest/browser-preview';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [angular({ include: ['src/**/*.page.ts'], tsconfig: 'tsconfig.app.json' })],
  optimizeDeps: {
    include: ['@angular/platform-browser', '@angular/router', '@analogjs/router'],
  },
  test: {
    include: ['src/**/*.browser.spec.ts'],
    setupFiles: ['./src/test/browser-setup.ts'],
    browser: {
      enabled: true,
      provider: preview(),
      instances: [{ browser: 'chromium' }],
    },
  },
});