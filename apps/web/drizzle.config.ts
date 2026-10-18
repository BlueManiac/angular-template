import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'turso',
  schema: [
    './src/features/**/*.schema.ts',
    './src/infrastructure/db/**/*.schema.ts',
  ],
  out: './drizzle',
  dbCredentials: process.env['TURSO_AUTH_TOKEN']
    ? {
        url: process.env['TURSO_DATABASE_URL'] ?? 'file:local.db',
        authToken: process.env['TURSO_AUTH_TOKEN'],
      }
    : { url: process.env['TURSO_DATABASE_URL'] ?? 'file:local.db' },
});