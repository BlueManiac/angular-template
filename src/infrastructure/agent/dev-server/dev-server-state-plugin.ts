import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { createLogger, type LogErrorOptions, type Logger, type Plugin } from 'vite';
import { serviceInputRevision } from '../service-inputs';

type BrowserEvent = {
  clientId: string;
  type: 'browser-error' | 'client-heartbeat' | 'console-error' | 'console-warn' | 'page-ready' | 'unhandled-rejection';
  message?: string;
  route?: string;
  stack?: string;
};

type Issue = {
  kind: 'browser-error' | 'console-error' | 'unhandled-rejection';
  message: string;
  route?: string;
  stack?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  count: number;
};

type ServerState = {
  owner: 'agent' | 'user';
  pid: number;
  command: string;
  cwd: string;
  startedAt: string;
  heartbeatAt: string;
  port?: number;
  url?: string;
};

type ServiceError = {
  message: string;
  stack?: string;
  occurredAt: string;
};

type ViteDiagnostic = {
  kind: 'client-compilation-error' | 'server-compilation-error' | 'compilation-error';
  source?: string;
  file: string;
  line?: number;
  column?: number;
  message: string;
  diagnosticCount: number;
  occurredAt: string;
};

type DevState = {
  status: 'degraded' | 'error' | 'pending' | 'ready';
  validatedRevision?: string;
  updatedAt: string;
  server: ServerState;
  error?: ServiceError;
  diagnostics: ViteDiagnostic[];
  clients: Record<string, { route?: string; lastSeenAt: string; issues: Issue[] }>;
};

const maxClientAgeMs = 45_000;
const serverHeartbeatMs = 15_000;
const maxHistoryEntries = 30;
const maxDiagnostics = 10;
const clientObserverModuleId = 'virtual:agent-dev-client-observer';
const resolvedClientObserverModuleId = `\0${clientObserverModuleId}`;
const clientObserverModuleUrl = `/@id/__x00__${clientObserverModuleId}`;
const clientObserverEntry = resolve('src/infrastructure/agent/dev-server/dev-client-observer.ts');

type HistoryEntry = {
  timestamp: string;
  action: 'client-added' | 'client-removed' | 'service-started' | 'state-restored';
  clientId?: string;
  reason?: string;
};

type DevStateRuntime = {
  state: DevState;
  writes: Promise<void>;
  configured: boolean;
  heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  compilationPending: boolean;
  compilationRevision?: string;
  transformTargets: Map<string, ViteDiagnostic['kind']>;
};

export type AgentDevServerStatePluginOptions = {
  observeClientRuntime?: boolean;
};

export type ServerCompilationDiagnostic = {
  source: string;
  file: string;
  line?: number;
  column?: number;
  message: string;
  diagnosticCount: number;
};

export type ServerDiagnostics = {
  clearServerDiagnostics(): void;
  recordServerDiagnostic(diagnostic: ServerCompilationDiagnostic): void;
};

type AgentProcess = typeof globalThis & {
  __agentDevStateRuntime?: DevStateRuntime;
  __agentDevRecordViteDiagnostic?: (error: NonNullable<LogErrorOptions['error']>) => boolean;
  __agentDevRecordViteDiagnosticMessage?: (message: string) => void;
};

export function agentDevLogger(): Logger {
  const logger = createLogger();
  return {
    ...logger,
    error(message: string, options?: LogErrorOptions): void {
      const agentProcess = globalThis as AgentProcess;
      const recorded = options?.error ? agentProcess.__agentDevRecordViteDiagnostic?.(options.error) : false;
      if (!recorded) {
        agentProcess.__agentDevRecordViteDiagnosticMessage?.(message);
      }
      logger.error(message, options);
    },
  };
}

function setServiceError(state: DevState, error: Error): void {
  state.status = 'error';
  state.error = {
    message: error.message,
    ...(error.stack ? { stack: error.stack } : {}),
    occurredAt: new Date().toISOString(),
  };
}

function persistRuntimeState(runtime: DevStateRuntime): void {
  const stateDirectory = resolve('.agent/dev-server-state');
  const stateFile = resolve(stateDirectory, 'service.json');
  runtime.state.updatedAt = new Date().toISOString();
  const snapshot = JSON.stringify(runtime.state, null, 2);
  runtime.writes = runtime.writes
    .catch(() => undefined)
    .then(async () => {
      await mkdir(stateDirectory, { recursive: true });
      const temporaryFile = `${stateFile}.${process.pid}.tmp`;
      await writeFile(temporaryFile, `${snapshot}\n`);
      await rename(temporaryFile, stateFile);
    });
}

function isBrowserEvent(value: unknown): value is BrowserEvent {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const event = value as Record<string, unknown>;
  return typeof event.clientId === 'string' && typeof event.type === 'string' && ['browser-error', 'client-heartbeat', 'console-error', 'console-warn', 'page-ready', 'unhandled-rejection'].includes(event.type);
}

export function agentDevServerStatePlugin(options: AgentDevServerStatePluginOptions = {}) {
  const observeClientRuntime = options.observeClientRuntime ?? false;
  const stateDirectory = resolve('.agent/dev-server-state');
  const stateFile = resolve(stateDirectory, 'service.json');
  const historyFile = resolve(stateDirectory, 'history.jsonl');
  const agentProcess = globalThis as AgentProcess;
  const runtime: DevStateRuntime = agentProcess.__agentDevStateRuntime ?? {
    state: {
      status: 'ready',
      updatedAt: new Date().toISOString(),
      server: {
        owner: process.env.AGENT_DEV_SERVER === '1' ? 'agent' : 'user',
        pid: process.pid,
        command: process.argv.join(' '),
        cwd: process.cwd(),
        startedAt: new Date().toISOString(),
        heartbeatAt: new Date().toISOString(),
      },
      diagnostics: [],
      clients: {},
    } satisfies DevState,
    writes: Promise.resolve(),
    configured: false,
    heartbeatTimer: undefined,
    compilationPending: false,
    transformTargets: new Map(),
  };
  agentProcess.__agentDevStateRuntime = runtime;
  runtime.transformTargets ??= new Map();
  runtime.compilationPending ??= false;
  if (runtime.heartbeatTimer) {
    clearInterval(runtime.heartbeatTimer);
  }
  runtime.heartbeatTimer = undefined;
  runtime.configured = false;
  const state = runtime.state;
  state.diagnostics = [];
  delete state.error;
  const legacyServer = state.server as ServerState & { ownership?: ServerState['owner'] };
  if (legacyServer.ownership) {
    legacyServer.owner = legacyServer.ownership;
    delete legacyServer.ownership;
  }

  function recordHistory(entry: Omit<HistoryEntry, 'timestamp'>): void {
    const snapshot = `${JSON.stringify({ ...entry, timestamp: new Date().toISOString() })}\n`;
    runtime.writes = runtime.writes
      .catch(() => undefined)
      .then(async () => {
        await mkdir(stateDirectory, { recursive: true });
        const existingHistory = await readFile(historyFile, 'utf8').catch(() => '');
        const entries = `${existingHistory}${snapshot}`.trimEnd().split('\n').slice(-maxHistoryEntries);
        await writeFile(historyFile, `${entries.join('\n')}\n`);
      });
  }

  async function restoreState(): Promise<void> {
    try {
      const savedState: unknown = JSON.parse(await readFile(stateFile, 'utf8'));
      if (!savedState || typeof savedState !== 'object') {
        return;
      }

      const savedClients = (savedState as { clients?: unknown }).clients;
      if (savedClients && typeof savedClients === 'object' && !Array.isArray(savedClients)) {
        state.clients = savedClients as DevState['clients'];
        recordHistory({ action: 'state-restored' });
      }

    } catch {
      // No compatible prior state exists yet.
    }
  }

  function removeStaleClients(now = Date.now()): boolean {
    let removed = false;
    for (const [clientId, client] of Object.entries(state.clients)) {
      if (now - Date.parse(client.lastSeenAt) > maxClientAgeMs) {
        delete state.clients[clientId];
        recordHistory({ action: 'client-removed', clientId, reason: 'stale-heartbeat' });
        removed = true;
      }
    }
    return removed;
  }

  function persist(): void {
    persistRuntimeState(runtime);
  }

  function refreshStatus(): void {
    if (state.status !== 'error') {
      state.status = runtime.compilationPending ? 'pending' : state.diagnostics.length > 0 ? 'degraded' : 'ready';
    }
  }

  refreshStatus();

  function recordDiagnostic(diagnostic: ViteDiagnostic): void {
    state.diagnostics = [
      diagnostic,
      ...state.diagnostics.filter((item) => item.file !== diagnostic.file || item.kind !== diagnostic.kind),
    ].slice(0, maxDiagnostics);
    refreshStatus();
    persist();
  }

  function reportServiceError(error: Error): void {
    setServiceError(state, error);
    persist();
  }

  const setCompilationPending = (pending: boolean): void => {
    if (pending && !runtime.compilationPending) {
      runtime.compilationRevision = serviceInputRevision('dev-server-state');
      state.diagnostics = state.diagnostics.filter((diagnostic) => diagnostic.source !== '@analogjs/vite-plugin-angular:watch' && diagnostic.source !== '@analogjs/vite-plugin-angular');
    } else if (runtime.compilationPending && runtime.compilationRevision) {
      state.validatedRevision = runtime.compilationRevision;
    }
    runtime.compilationPending = pending;
    refreshStatus();
    persist();
  };

  function recordViteDiagnosticMessage(message: string, errorId: string, source?: string): void {
    const diagnosticLines = message.replace('Internal server error: ', '').split('\n').filter((line) => /:\d+:\d+: /.test(line));
    const primaryDiagnostic = diagnosticLines[0];
    const match = primaryDiagnostic?.match(/^(.*):(\d+):(\d+): (.*)$/);
    const errorFile = errorId.split(/[?#]/, 1)[0] ?? errorId;
    const file = relative(process.cwd(), match?.[1] ?? errorFile);
    const kind = runtime.transformTargets.get(errorFile) ?? runtime.transformTargets.get(resolve(errorFile)) ?? 'compilation-error';
    const diagnostic: ViteDiagnostic = match
      ? {
          kind,
          ...(source ? { source } : {}),
          file,
          line: Number(match[2]),
          column: Number(match[3]),
          message: match[4] ?? message,
          diagnosticCount: diagnosticLines.length || 1,
          occurredAt: new Date().toISOString(),
        }
      : {
          kind,
          ...(source ? { source } : {}),
          file,
          message,
          diagnosticCount: 1,
          occurredAt: new Date().toISOString(),
        };
    recordDiagnostic(diagnostic);
  }

  function recordServerDiagnostic(diagnostic: ServerCompilationDiagnostic): void {
    recordDiagnostic({
      kind: 'server-compilation-error',
      ...diagnostic,
      file: relative(process.cwd(), diagnostic.file),
      occurredAt: new Date().toISOString(),
    });
  }

  function clearServerDiagnostics(): void {
    const previousCount = state.diagnostics.length;
    state.diagnostics = state.diagnostics.filter((diagnostic) => diagnostic.kind !== 'server-compilation-error');
    if (state.diagnostics.length !== previousCount) {
      refreshStatus();
      persist();
    }
  }

  function recordViteDiagnostic(error: NonNullable<LogErrorOptions['error']>): boolean {
    const errorWithMetadata = error as { id?: unknown; plugin?: unknown };
    const errorId = errorWithMetadata.id;
    if (typeof errorId !== 'string') {
      return false;
    }

    recordViteDiagnosticMessage(error.message, errorId, typeof errorWithMetadata.plugin === 'string' ? errorWithMetadata.plugin : undefined);
    return true;
  }
  agentProcess.__agentDevRecordViteDiagnostic = recordViteDiagnostic;
  agentProcess.__agentDevRecordViteDiagnosticMessage = (message) => {
    const match = message.startsWith('Internal server error:') ? message.match(/\n\s*File: ([^\n]+)/) : undefined;
    if (match?.[1]) {
      const plugin = message.match(/\n\s*Plugin: ([^\n]+)/)?.[1];
      recordViteDiagnosticMessage(message, match[1], plugin);
    }
  };

  function record(event: BrowserEvent): void {
    const now = new Date().toISOString();
    removeStaleClients(Date.parse(now));
    const existingClient = state.clients[event.clientId];
    const client = existingClient ?? { lastSeenAt: now, issues: [] };
    state.clients[event.clientId] = client;
    if (!existingClient) {
      recordHistory({ action: 'client-added', clientId: event.clientId, reason: event.type });
    }
    client.lastSeenAt = now;
    if (event.route) {
      client.route = event.route;
    }

    if (event.type === 'client-heartbeat') {
      persist();
      return;
    }

    if (event.type === 'page-ready') {
      state.clients[event.clientId] = { ...(event.route ? { route: event.route } : {}), lastSeenAt: now, issues: [] };
    } else {
      if (event.type !== 'console-warn') {
        const message = event.message ?? 'Unknown browser error';
        const issue = client.issues.find((item) => item.kind === event.type && item.message === message && item.route === event.route);

        if (issue) {
          issue.lastSeenAt = now;
          issue.count += 1;
        } else {
          client.issues.push({
            kind: event.type,
            message,
            ...(event.route ? { route: event.route } : {}),
            ...(event.stack ? { stack: event.stack } : {}),
            firstSeenAt: now,
            lastSeenAt: now,
            count: 1,
          });
        }
      }
    }

    persist();
  }

  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  const plugin: Plugin = {
    name: 'agent-dev-state',
    apply: 'serve',
    config() {
      return { customLogger: agentDevLogger() };
    },
    resolveId(id) {
      return id === clientObserverModuleId ? resolvedClientObserverModuleId : undefined;
    },
    load(id) {
      if (id !== resolvedClientObserverModuleId) {
        return undefined;
      }

      return `import { startDevClientObserver } from ${JSON.stringify(clientObserverEntry)};\nstartDevClientObserver();`;
    },
    transformIndexHtml() {
      if (!observeClientRuntime) {
        return undefined;
      }

      return [{ tag: 'script', attrs: { type: 'module', src: clientObserverModuleUrl }, injectTo: 'head' }];
    },
    transform(_code, id, options) {
      const errorFile = id.split(/[?#]/, 1)[0] ?? id;
      const file = relative(process.cwd(), errorFile);
      const kind = options?.ssr ? 'server-compilation-error' : 'client-compilation-error';
      runtime.transformTargets.set(errorFile, kind);
      const previousCount = state.diagnostics.length;
      state.diagnostics = state.diagnostics.filter((diagnostic) => diagnostic.file !== file || diagnostic.kind !== kind);
      if (state.diagnostics.length !== previousCount) {
        refreshStatus();
        persist();
      }
      return null;
    },
    async configureServer(server) {
      if (!runtime.configured) {
        runtime.configured = true;
        await restoreState();
        removeStaleClients();
        recordHistory({ action: 'service-started', reason: state.server.owner });
        heartbeatTimer = setInterval(() => {
          state.server.heartbeatAt = new Date().toISOString();
          removeStaleClients();
          persist();
        }, serverHeartbeatMs).unref();
        runtime.heartbeatTimer = heartbeatTimer;
      }
      server.httpServer?.once('listening', () => {
        const address = server.httpServer?.address();
        if (address && typeof address === 'object') {
          state.server.port = address.port;
          state.server.url = `http://localhost:${address.port}`;
          refreshStatus();
          persist();
        }
      });
      server.httpServer?.once('error', (error) => {
        reportServiceError(error);
      });
      persist();
      server.hot.on('agent:runtime-event', (event: unknown) => {
        if (isBrowserEvent(event)) {
          record(event);
        }
      });
    },
    closeBundle() {
      if (heartbeatTimer && runtime.heartbeatTimer === heartbeatTimer) {
        clearInterval(heartbeatTimer);
        runtime.heartbeatTimer = undefined;
        runtime.configured = false;
      }
      heartbeatTimer = undefined;
    },
  };

  return {
    plugin,
    setCompilationPending,
    serverDiagnostics: {
      clearServerDiagnostics,
      recordServerDiagnostic,
    },
  };
}