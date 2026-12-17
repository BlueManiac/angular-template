import { readFile } from 'node:fs/promises';
import { projectPath } from './paths.ts';
import { requestServiceCheck } from './input-revisions.ts';
import { serviceStateFile, type ServiceStatus } from './service-storage.ts';
import type { StatusReporter } from './types.ts';

type ServiceState = {
  status: ServiceStatus;
  validatedRevision?: string;
  summary?: string;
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
  summary?: string;
  heartbeatAgeMs?: number;
  diagnostics?: number;
  diagnosticMessages?: unknown[];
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
    ...(typeof value.summary === 'string' ? { summary: value.summary } : {}),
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

async function readFinalState(stateFile: string, serviceName: string, settleTimeoutMs: number, revisionForService: () => string): Promise<ServiceState> {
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
      const revision = revisionForService();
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

async function inspectService(serviceName: string, revisionForService: () => string): Promise<ServiceStatusRecord> {
  const stateFile = serviceStateFile(serviceName);
  try {
    const state = await readFinalState(stateFile, serviceName, settleTimeoutMs, revisionForService);
    const heartbeatAgeMs = Date.now() - Date.parse(state.server.heartbeatAt);
    const available = isProcessLive(state.server.pid) && Number.isFinite(heartbeatAgeMs) && heartbeatAgeMs >= 0 && heartbeatAgeMs <= heartbeatTimeoutMs;
    const status = available ? state.status : 'error';

    return {
      service: serviceName,
      stateFile: projectPath(process.cwd(), stateFile),
      status,
      available,
      pid: state.server.pid,
      ...(state.server.url ? { url: state.server.url } : {}),
      ...(state.summary !== undefined ? { summary: state.summary } : {}),
      heartbeatAgeMs,
      diagnostics: state.diagnostics.length,
      ...(status !== 'ready' && state.diagnostics.length > 0 ? { diagnosticMessages: state.diagnostics } : {}),
    };
  } catch (error) {
    const saved = await readFile(stateFile, 'utf8').then(text => parseState(JSON.parse(text))).catch(() => undefined);
    return {
      service: serviceName,
      stateFile: projectPath(process.cwd(), stateFile),
      status: 'error',
      available: false,
      ...(saved?.diagnostics.length ? { diagnostics: saved.diagnostics.length, diagnosticMessages: saved.diagnostics } : {}),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function reportServices(serviceNames: string[], revisions: ReadonlyMap<string, () => string>, json = false, statusReporters: readonly StatusReporter[] = []): Promise<void> {
  if (serviceNames.length === 0 || serviceNames.some((serviceName) => !/^[a-z][a-z0-9-]*$/.test(serviceName))) {
    throw new Error('Usage: bun run watchtower -- <service-directory> [service-directory...]');
  }

  const services = await Promise.all(serviceNames.map(name => {
    const revision = revisions.get(name);
    if (!revision) throw new Error(`No input snapshot configured for ${name}`);
    return inspectService(name, revision);
  }));
  if (!json) {
    console.log(`${services.filter(service => service.status === 'ready').length}/${services.length} services ready`);
  }
  const nameWidth = Math.max(...services.map(service => service.service.length));
  for (const service of services) {
    if (json) {
      console.log(JSON.stringify(service));
      continue;
    }
    const details = [service.url, service.summary?.replace(/\s+/g, ' ').trim()].filter(Boolean).join('  ');
    console.log(`  ${service.status.toUpperCase().padEnd(8)} ${details ? `${service.service.padEnd(nameWidth)}  ${details}` : service.service}`);
    if (service.status !== 'ready') {
      console.log(`    State: ${service.stateFile}${service.pid ? ` (PID ${service.pid})` : ''}`);
      if (service.error) console.log(`    ${service.error}`);
      for (const diagnostic of service.diagnosticMessages ?? []) {
        const message = typeof diagnostic === 'string' ? diagnostic : JSON.stringify(diagnostic, null, 2);
        console.log(message.split('\n').map(line => `    ${line}`).join('\n'));
      }
    }
  }

  if (!json) {
    const context = { root: process.cwd(), services: services.map(service => ({ name: service.service, ...(service.pid !== undefined ? { pid: service.pid } : {}) })) };
    for (const report of statusReporters) await report(context);
  }

  if (services.some((service) => service.status !== 'ready')) {
    process.exitCode = 1;
  }
}
