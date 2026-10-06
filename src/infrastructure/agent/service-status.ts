import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { requestServiceCheck, serviceInputRevision } from './service-inputs';
import type { ServiceStatus } from './service-state';

type ServiceState = {
  status: ServiceStatus;
  validatedRevision?: string;
  server: {
    pid: number;
    heartbeatAt: string;
    url?: string;
  };
  diagnostics: unknown[];
};

type ServiceStatusRecord = {
  service: string;
  stateFile: string;
  status: ServiceStatus;
  available: boolean;
  pid?: number;
  url?: string;
  heartbeatAgeMs?: number;
  diagnostics?: number;
  error?: string;
};

const settlePollIntervalMs = 10;
const heartbeatTimeoutMs = 45_000;
const settleTimeoutMs = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object';
}

function parseState(value: unknown): ServiceState | undefined {
  if (!isRecord(value) || !['degraded', 'error', 'pending', 'ready'].includes(String(value.status)) || !isRecord(value.server) || !Array.isArray(value.diagnostics)) {
    return undefined;
  }

  const { server } = value;
  if (typeof server.pid !== 'number' || typeof server.heartbeatAt !== 'string' || (server.url !== undefined && typeof server.url !== 'string')) {
    return undefined;
  }

  return {
    status: value.status as ServiceStatus,
    server: { pid: server.pid, heartbeatAt: server.heartbeatAt, ...(typeof server.url === 'string' ? { url: server.url } : {}) },
    diagnostics: value.diagnostics,
    ...(typeof value.validatedRevision === 'string' ? { validatedRevision: value.validatedRevision } : {}),
  };
}

function isProcessLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function readFinalState(stateFile: string, serviceName: string, settleTimeoutMs: number): Promise<ServiceState> {
  const deadline = Date.now() + settleTimeoutMs;
  let requestedRevision: string | undefined;
  while (true) {
    const parsed = parseState(JSON.parse(await readFile(stateFile, 'utf8')));
    if (!parsed) {
      throw new Error(`Invalid ${serviceName} service state: ${stateFile}`);
    }
    const heartbeatAgeMs = Date.now() - Date.parse(parsed.server.heartbeatAt);
    if (!isProcessLive(parsed.server.pid) || !Number.isFinite(heartbeatAgeMs) || heartbeatAgeMs < 0 || heartbeatAgeMs > heartbeatTimeoutMs) {
      return parsed;
    }
    if (parsed.status !== 'pending') {
      if (!parsed.validatedRevision) {
        throw new Error(`${serviceName} watcher must be restarted to report validated input revisions`);
      }
      const revision = serviceInputRevision(serviceName);
      if (parsed.validatedRevision === revision) {
        return parsed;
      }
      if (requestedRevision !== revision) {
        await requestServiceCheck(serviceName, revision);
        requestedRevision = revision;
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${serviceName} service status to settle: ${stateFile}`);
    }
    await wait(settlePollIntervalMs);
  }
}

async function inspectService(serviceName: string): Promise<ServiceStatusRecord> {
  const stateFile = resolve('.agent', serviceName, 'service.json');
  try {
    const state = await readFinalState(stateFile, serviceName, settleTimeoutMs);
    const heartbeatAgeMs = Date.now() - Date.parse(state.server.heartbeatAt);
    const available = isProcessLive(state.server.pid) && Number.isFinite(heartbeatAgeMs) && heartbeatAgeMs >= 0 && heartbeatAgeMs <= heartbeatTimeoutMs;
    const status = available ? state.status : 'error';

    return {
      service: serviceName,
      stateFile: relative(process.cwd(), stateFile),
      status,
      available,
      pid: state.server.pid,
      ...(state.server.url ? { url: state.server.url } : {}),
      heartbeatAgeMs,
      diagnostics: state.diagnostics.length,
    };
  } catch (error) {
    return {
      service: serviceName,
      stateFile: relative(process.cwd(), stateFile),
      status: 'error',
      available: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function main(): Promise<void> {
  const serviceNames = process.argv.slice(2);
  if (serviceNames.length === 0 || serviceNames.some((serviceName) => !/^[a-z][a-z0-9-]*$/.test(serviceName))) {
    throw new Error('Usage: bun run services:status -- <service-directory> [service-directory...]');
  }

  const services = await Promise.all(serviceNames.map(inspectService));
  for (const service of services) {
    console.log(JSON.stringify(service));
  }

  if (services.some((service) => service.status !== 'ready')) {
    process.exitCode = 1;
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});