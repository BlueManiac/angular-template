import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    name: 'unit',
    environment: 'node',
    include: ['**/*.spec.ts'],
    exclude: ['node_modules/**', '.agent/**'],
    typecheck: { tsconfig: 'tsconfig.spec.json' },
  },
});
