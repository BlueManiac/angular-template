import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';

const authToken = process.env['TURSO_AUTH_TOKEN'];
const client = createClient({
  url: process.env['TURSO_DATABASE_URL'] ?? 'file:local.db',
  ...(authToken ? { authToken } : {}),
});

export const db = drizzle(client);