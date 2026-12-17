import { mkdir, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';

export type ServiceStatus = 'degraded' | 'error' | 'pending' | 'ready';

export type ServiceState<TDiagnostic = string> = {
  status: ServiceStatus;
  updatedAt: string;
  validatedRevision?: string;
  summary?: string;
  server: {
    pid: number;
    heartbeatAt: string;
    url?: string;
  };
  diagnostics: TDiagnostic[];
};

export function serviceStateFile(serviceName: string): string {
  return resolve('.watchtower', serviceName, 'service.json');
}

export async function replaceStateFile(temporaryFile: string, file: string): Promise<void> {
  for (let delay = 5; ; delay *= 2) {
    try {
      await rename(temporaryFile, file);
      return;
    } catch (error: unknown) {
      // On Windows a reader can briefly block replacement of the destination.
      if (process.platform !== 'win32' || delay > 160 || !error || typeof error !== 'object'
        || !('code' in error) || (error.code !== 'EPERM' && error.code !== 'EACCES' && error.code !== 'EBUSY')) throw error;
      await setTimeout(delay);
    }
  }
}

export async function persistServiceState<TDiagnostic>(serviceName: string, state: ServiceState<TDiagnostic>): Promise<void> {
  const stateFile = serviceStateFile(serviceName);
  const stateDirectory = resolve(stateFile, '..');
  state.updatedAt = new Date().toISOString();
  const temporaryFile = `${stateFile}.${process.pid}.tmp`;
  await mkdir(stateDirectory, { recursive: true });
  await writeFile(temporaryFile, `${JSON.stringify(state, null, 2)}\n`);
  await replaceStateFile(temporaryFile, stateFile);
}
