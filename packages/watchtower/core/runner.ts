import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { watchServiceChecks } from './input-revisions.ts';
import { projectPath } from './paths.ts';
import { isProcessLive } from './process-liveness.ts';
import { verifyWindowsOwners } from './processes-windows.ts';
import { persistServiceState, serviceStateFile, type ServiceState } from './service-storage.ts';
import type { InputSnapshot, WatchtowerConfig, WatchtowerPlugin } from './types.ts';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function serviceProcess(name: string): Promise<{ pid: number; heartbeatAt?: string } | undefined> {
  let saved: unknown;
  try {
    saved = JSON.parse(await readFile(serviceStateFile(name), 'utf8'));
  } catch (error: unknown) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (saved && typeof saved === 'object' && 'server' in saved && saved.server && typeof saved.server === 'object'
    && 'pid' in saved.server && typeof saved.server.pid === 'number' && Number.isInteger(saved.server.pid) && saved.server.pid > 0) {
    if (!isProcessLive(saved.server.pid)) return undefined;
    const heartbeatAt = 'heartbeatAt' in saved.server ? saved.server.heartbeatAt : undefined;
    return { pid: saved.server.pid, ...(typeof heartbeatAt === 'string' ? { heartbeatAt } : {}) };
  }
  throw new Error(`Invalid ${name} service ownership state`);
}

export async function serviceProcessIds(names: readonly string[]): Promise<(number | undefined)[]> {
  const owners = await Promise.all(names.map(serviceProcess));
  if (process.platform === 'win32') return verifyWindowsOwners(owners);
  return owners.map(owner => owner?.pid);
}

export async function assertServicesAvailable(names: string[]): Promise<void> {
  const owners = await serviceProcessIds(names);
  const index = owners.findIndex(pid => pid !== undefined && pid !== process.pid);
  if (index !== -1) throw new Error(`${names[index]} already has a live service (PID ${owners[index]})`);
}

export async function startWatchtower(config: WatchtowerConfig) {
  const root = resolve(config.root ?? process.cwd());
  const watcher: typeof import('@parcel/watcher') = createRequire(import.meta.url)('@parcel/watcher');
  if (root !== process.cwd()) throw new Error('Watchtower must run from its configured project root');
  const names = config.plugins.map(plugin => plugin.name);
  if (new Set(names).size !== names.length || names.some(name => !/^[a-z][a-z0-9-]*$/.test(name))) {
    throw new Error('Watchtower plugin names must be unique service identifiers');
  }
  await assertServicesAvailable(names);
  let stopping = false;
  let sourceError: string | undefined;
  const services = config.plugins.map(plugin => {
    const now = new Date().toISOString();
    return {
      plugin,
      state: { status: 'pending', updatedAt: now, server: { pid: process.pid, heartbeatAt: now }, diagnostics: [] } as ServiceState,
      validated: undefined as InputSnapshot | undefined,
      timer: undefined as ReturnType<typeof setTimeout> | undefined,
      running: undefined as Promise<void> | undefined,
      writes: Promise.resolve(),
      closeChecks: undefined as (() => void) | undefined,
    };
  });
  type Service = (typeof services)[number];
  const snapshot = (plugin: WatchtowerPlugin) => plugin.snapshot(root);
  function persist(service: Service): void {
    const state = { ...service.state, server: { ...service.state.server }, diagnostics: [...service.state.diagnostics] };
    service.writes = service.writes.catch(() => undefined)
      .then(() => persistServiceState(service.plugin.name, state))
      .catch((error: unknown) => console.error(`Watchtower: ${service.plugin.name} state write failed: ${message(error)}`));
  }
  function readInputs(service: Service): InputSnapshot | undefined {
    try {
      return snapshot(service.plugin);
    } catch (error: unknown) {
      service.state.status = 'error';
      service.state.diagnostics = [message(error)];
      persist(service);
      return undefined;
    }
  }
  function schedule(service: Service): void {
    if (stopping || service.running) return;
    if (service.timer) clearTimeout(service.timer);
    service.timer = setTimeout(() => {
      service.timer = undefined;
      void check(service);
    }, config.debounceMs ?? 150);
  }
  async function check(service: Service): Promise<void> {
    if (stopping || service.running) return;
    const inputs = readInputs(service);
    if (!inputs) return;
    if (sourceError) {
      service.state.status = 'error';
      service.state.diagnostics = [sourceError];
      service.state.validatedRevision = inputs.revision;
      persist(service);
      return;
    }
    if (inputs.revision === service.state.validatedRevision) return;
    const firstCheck = service.state.validatedRevision === undefined;
    service.state.status = 'pending';
    delete service.state.summary;
    service.state.diagnostics = [];
    persist(service);
    const changedFiles = [...new Set([...inputs.files.keys(), ...(service.validated?.files.keys() ?? [])])]
      .filter(file => inputs.files.get(file) !== service.validated?.files.get(file));
    service.running = Promise.resolve().then(async () => {
      try {
        const result = await service.plugin.check({ root, inputs, changedFiles, initial: !service.validated });
        service.validated = inputs;
        service.state.status = result.status ?? (result.diagnostics.length > 0 ? 'degraded' : 'ready');
        service.state.diagnostics = result.diagnostics;
        if (result.summary !== undefined) service.state.summary = result.summary;
        for (const warning of result.warnings ?? []) console.warn(`${service.plugin.name}: ${warning}`);
      } catch (error: unknown) {
        service.validated = undefined;
        service.state.status = 'error';
        service.state.diagnostics = [message(error)];
      } finally {
        if (sourceError) {
          service.state.status = 'error';
          service.state.diagnostics = [sourceError];
        }
        service.state.validatedRevision = inputs.revision;
        if (firstCheck || service.state.status !== 'ready') {
          console.log(`Watchtower: ${service.plugin.name} ${service.state.status}`);
        }
        for (const diagnostic of service.state.diagnostics) console.error(diagnostic);
        service.running = undefined;
        persist(service);
        const latest = stopping ? undefined : readInputs(service);
        if (latest && latest.revision !== inputs.revision) schedule(service);
      }
    });
    await service.running;
  }
  const subscription = await watcher.subscribe(root, (error, events) => {
    if (error) {
      sourceError = message(error);
      for (const service of services) {
        service.state.status = 'error';
        service.state.diagnostics = [sourceError];
        const inputs = readInputs(service);
        if (inputs) service.state.validatedRevision = inputs.revision;
        persist(service);
      }
      return;
    }
    for (const service of services) {
      if (events.some(event => {
        const file = projectPath(root, event.path);
        return service.plugin.accepts?.(file) ?? (service.validated?.files.has(file) || readInputs(service)?.files.has(file) || false);
      })) schedule(service);
    }
  }, { ignore: ['node_modules', '.git', '.agent', '.watchtower', 'dist', ...(config.ignore ?? [])] });
  try {
    for (const service of services) {
      service.closeChecks = await watchServiceChecks(service.plugin.name, () => schedule(service));
      persist(service);
    }
  } catch (error: unknown) {
    await subscription.unsubscribe();
    for (const service of services) service.closeChecks?.();
    await Promise.all(services.map(service => service.writes));
    throw error;
  }
  const heartbeat = setInterval(() => {
    for (const service of services) {
      service.state.server.heartbeatAt = new Date().toISOString();
      persist(service);
    }
  }, config.heartbeatMs ?? 15_000).unref();
  await Promise.all(services.map(check));

  return {
    async close(): Promise<void> {
      if (stopping) return;
      stopping = true;
      clearInterval(heartbeat);
      await subscription.unsubscribe();
      for (const service of services) {
        if (service.timer) clearTimeout(service.timer);
        service.closeChecks?.();
      }
      await Promise.all(services.map(service => service.running));
      await Promise.all(services.map(service => service.plugin.dispose?.()));
      await Promise.all(services.map(service => service.writes));
    },
  };
}

export async function runWatchtower(config: WatchtowerConfig): Promise<void> {
  const runner = await startWatchtower(config);
  const stop = () => {
    void runner.close().then(() => process.exit(0), (error: unknown) => {
      console.error(message(error));
      process.exit(1);
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}