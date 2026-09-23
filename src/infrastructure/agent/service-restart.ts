import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

type ServiceState = {
  server?: { url?: unknown };
};

function isLocalServiceUrl(value: string): boolean {
  const url = new URL(value);
  return url.protocol === 'http:' && ['127.0.0.1', '::1', 'localhost'].includes(url.hostname);
}

async function main(): Promise<void> {
  const [serviceName] = process.argv.slice(2);
  if (!serviceName || !/^[a-z][a-z0-9-]*$/.test(serviceName)) {
    throw new Error('Usage: bun run service:restart -- <service-directory>');
  }

  const stateFile = resolve('.agent', serviceName, 'service.json');
  const state = JSON.parse(await readFile(stateFile, 'utf8')) as ServiceState;
  const url = state.server?.url;
  if (typeof url !== 'string' || !isLocalServiceUrl(url)) {
    throw new Error(`No loopback URL is available for ${serviceName}: ${stateFile}`);
  }

  const response = await fetch(new URL('/__agent/restart', url), { method: 'POST' });
  if (response.status !== 202) {
    throw new Error(`Restart request for ${serviceName} failed with HTTP ${response.status}.`);
  }

  console.log(JSON.stringify({ service: serviceName, status: 'restarting' }));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});