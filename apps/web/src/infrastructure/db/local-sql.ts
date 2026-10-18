import { createClient } from '@libsql/client';

type SqlArgument = string | number | null;
const usage = String.raw`Usage: bun run db:sql -- "SELECT * FROM users WHERE email = ?" "[\"name@example.com\"]"`;

function parseArguments(rawArguments: string | undefined): SqlArgument[] {
  if (rawArguments === undefined) {
    return [];
  }

  const parsedArguments: unknown = JSON.parse(rawArguments);
  if (!Array.isArray(parsedArguments) || !parsedArguments.every((argument) =>
    argument === null || typeof argument === 'string' || typeof argument === 'number')) {
    throw new Error('Parameters must be a JSON array of strings, numbers, or null values.');
  }

  return parsedArguments;
}

async function main(): Promise<void> {
  const [databaseUrl, sql, rawArguments] = process.argv.slice(2);
  if (databaseUrl === undefined || sql === undefined) {
    throw new Error(usage);
  }

  const client = createClient({ url: databaseUrl });

  try {
    const result = await client.execute({ sql, args: parseArguments(rawArguments) });
    console.log(JSON.stringify(result.rows, null, 2));
  } finally {
    client.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
