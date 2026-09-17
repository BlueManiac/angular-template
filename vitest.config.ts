import angular from '@analogjs/vite-plugin-angular';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [angular({ include: ['src/**/*.page.ts'], tsconfig: 'tsconfig.app.json' })],
  test: {
    projects: [
      {
        plugins: [angular({ include: ['src/**/*.page.ts'], tsconfig: 'tsconfig.app.json' })],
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