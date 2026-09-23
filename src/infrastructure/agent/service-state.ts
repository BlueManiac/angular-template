import { mkdir, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export type ServiceStatus = 'degraded' | 'error' | 'pending' | 'ready';

export type ServiceState = {
  status: ServiceStatus;
  updatedAt: string;
  server: {
    pid: number;
    heartbeatAt: string;
    url?: string;
  };
  diagnostics: string[];
};

export function serviceStateFile(serviceName: string): string {
  return resolve('.agent', serviceName, 'service.json');
}

export async function persistServiceState(serviceName: string, state: ServiceState): Promise<void> {
  const stateFile = serviceStateFile(serviceName);
  const stateDirectory = resolve(stateFile, '..');
  state.updatedAt = new Date().toISOString();
  const temporaryFile = `${stateFile}.${process.pid}.tmp`;
  await mkdir(stateDirectory, { recursive: true });
  await writeFile(temporaryFile, `${JSON.stringify(state, null, 2)}\n`);
  await rename(temporaryFile, stateFile);
}
