import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { projectPath } from '../../core/paths.ts';
import { replaceStateFile } from '../../core/service-storage.ts';
import { fileURLToPath } from 'node:url';
import { transformWithOxc, type Plugin, type WebSocketClient } from 'vite';
import { parseClientReport, type ClientReport } from './client-protocol.ts';

type ClientIssue = {
  kind: 'browser-error' | 'console-error' | 'unhandled-rejection';
  message: string;
  stack?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  count: number;
};

type ClientObservation = {
  generation: string;
  navigation: number;
  route: string;
  coverage: 'unknown' | 'observed';
  lastSeenAt: string;
  issues: ClientIssue[];
};

export type ClientRuntimeState = {
  status: 'unknown' | 'observed' | 'issues';
  generation: string;
  updatedAt: string;
  server: { pid: number; heartbeatAt: string };
  clients: Record<string, ClientObservation>;
};

type ClientPublication = { writes: Promise<void>; owner?: { stop(): void } };
type ClientProcess = typeof globalThis & { __watchtowerClientPublication?: ClientPublication };

const moduleId = 'virtual:watchtower-client-observer';
const resolvedModuleId = `\0${moduleId}`;
const moduleUrl = `/@id/__x00__${moduleId}`;
const maxClientAgeMs = 45_000;

export function watchtowerClientPlugin(accepts: (file: string) => boolean): Plugin {
  const clientProcess = globalThis as ClientProcess;
  const publication = clientProcess.__watchtowerClientPublication ??= { writes: Promise.resolve() };
  const stateFile = resolve('.watchtower/vite-client/state.json');
  const state: ClientRuntimeState = {
    status: 'unknown',
    generation: randomUUID(),
    updatedAt: new Date().toISOString(),
    server: { pid: process.pid, heartbeatAt: new Date().toISOString() },
    clients: {},
  };
  const connections = new Map<string, WebSocketClient>();
  const contexts = new WeakMap<WebSocketClient, Map<string, Pick<ClientReport, 'generation' | 'navigation' | 'route'>>>();
  let dispose: (() => void) | undefined;
  let active = false;
  const owner = {
    stop() {
      if (!active) return;
      active = false;
      dispose?.();
    },
  };

  function persist(): Promise<void> {
    const observed = Object.values(state.clients).filter(client => client.generation === state.generation && client.coverage === 'observed');
    state.status = observed.length === 0 ? 'unknown' : observed.some(client => client.issues.length > 0) ? 'issues' : 'observed';
    state.updatedAt = new Date().toISOString();
    const snapshot = JSON.stringify(state, null, 2);
    publication.writes = publication.writes.catch(() => undefined).then(async () => {
      if (publication.owner !== owner) return;
      await mkdir(dirname(stateFile), { recursive: true });
      const temporary = `${stateFile}.${process.pid}.tmp`;
      await writeFile(temporary, `${snapshot}\n`);
      await replaceStateFile(temporary, stateFile);
    });
    return publication.writes;
  }

  function prune(now: number): void {
    for (const [session, client] of Object.entries(state.clients)) {
      if (now - Date.parse(client.lastSeenAt) >= maxClientAgeMs) {
        delete state.clients[session];
        connections.delete(session);
      }
    }
  }

  function record(event: ClientReport, connection: WebSocketClient): void {
    const now = new Date().toISOString();
    prune(Date.parse(now));
    let client = state.clients[event.sessionId];
    if (client && connections.get(event.sessionId) !== connection) return;
    if (event.type === 'client-heartbeat') {
      if (client && client.generation === event.generation && client.navigation === event.navigation && client.route === event.route) {
        client.lastSeenAt = now;
        void persist().catch(console.error);
      }
      return;
    }
    if (event.generation !== state.generation) return;
    const sessionContexts = contexts.get(connection) ?? new Map<string, Pick<ClientReport, 'generation' | 'navigation' | 'route'>>();
    const context = sessionContexts.get(event.sessionId);
    if (context && (context.generation !== event.generation || event.navigation < context.navigation || (event.navigation === context.navigation && event.route !== context.route))) return;
    if (!context && sessionContexts.size >= 50) return;
    if (event.type === 'page-hidden') {
      if (client && client.generation === event.generation && client.navigation === event.navigation) {
        delete state.clients[event.sessionId];
        connections.delete(event.sessionId);
        void persist().catch(console.error);
      }
      return;
    }
    sessionContexts.set(event.sessionId, { generation: event.generation, navigation: event.navigation, route: event.route });
    contexts.set(connection, sessionContexts);
    if (!client || event.navigation > client.navigation) {
      if (Object.keys(state.clients).length >= 50) {
        const oldest = Object.keys(state.clients)[0];
        if (oldest) { delete state.clients[oldest]; connections.delete(oldest); }
      }
      client = { generation: event.generation, navigation: event.navigation, route: event.route, coverage: 'unknown', lastSeenAt: now, issues: [] };
      state.clients[event.sessionId] = client;
      connections.set(event.sessionId, connection);
    }
    client.lastSeenAt = now;
    if (event.type === 'navigation') {
      client.coverage = 'unknown';
      client.issues = [];
    } else if (event.type === 'page-observed') {
      client.coverage = 'observed';
    } else if (event.type !== 'console-warn' && event.message) {
      const issue = client.issues.find(item => item.kind === event.type && item.message === event.message);
      if (issue) { issue.lastSeenAt = now; issue.count += 1; }
      else client.issues = [{ kind: event.type, message: event.message, ...(event.stack ? { stack: event.stack } : {}), firstSeenAt: now, lastSeenAt: now, count: 1 }, ...client.issues].slice(0, 10);
    }
    void persist().catch(console.error);
  }

  return {
    name: 'vite-client',
    apply: 'serve',
    resolveId(id) { return id === moduleId || id.startsWith(`${moduleId}?`) ? `\0${id}` : undefined; },
    async load(id) {
      if (id === resolvedModuleId || id.startsWith(`${resolvedModuleId}?`)) {
        const generation = new URLSearchParams(id.slice(resolvedModuleId.length)).get('generation') ?? state.generation;
        const observerFile = fileURLToPath(new URL('./dev-client-observer.ts', import.meta.url));
        this.addWatchFile(observerFile);
        const source = await readFile(observerFile, 'utf8');
        const transformed = await transformWithOxc(source, observerFile, { lang: 'ts' });
        return `${transformed.code}\nstartDevClientObserver(${JSON.stringify({ generation })});`;
      }
      return undefined;
    },
    transformIndexHtml: {
      order: 'pre',
      handler() {
        const query = new URLSearchParams({ generation: state.generation });
        return [{ tag: 'script', attrs: { type: 'module', src: `${moduleUrl}?${query}` }, injectTo: 'head-prepend' }];
      },
    },
    async configureServer(server) {
      if (server.config.server?.middlewareMode) return;
      publication.owner?.stop();
      publication.owner = owner;
      active = true;
      const onReport = (data: unknown, connection: WebSocketClient) => {
        if (!active) return;
        const report = parseClientReport(data);
        if (report) record(report, connection);
      };
      const onSource = (_event: string, file: string) => {
        const path = projectPath(server.config.root, file);
        if (!active || !accepts(path)) return;
        state.generation = randomUUID();
        for (const client of Object.values(state.clients)) { client.coverage = 'unknown'; client.issues = []; }
        server.ws.send('watchtower:client-invalidate', { generation: state.generation });
        void persist().catch(console.error);
      };
      const onDisconnect = (_data: unknown, connection: WebSocketClient) => {
        if (!active) return;
        for (const [session, owner] of connections) {
          if (owner === connection) { connections.delete(session); delete state.clients[session]; }
        }
        void persist().catch(console.error);
      };
      server.ws.on('vite:client:disconnect', onDisconnect);
      server.ws.on('watchtower:client-report', onReport);
      server.watcher.on('all', onSource);
      const heartbeat = setInterval(() => {
        prune(Date.now());
        state.server.heartbeatAt = new Date().toISOString();
        void persist().catch(console.error);
      }, 15_000).unref();
      dispose = () => {
        clearInterval(heartbeat);
        server.ws.off('vite:client:disconnect', onDisconnect);
        server.ws.off('watchtower:client-report', onReport);
        server.watcher.off('all', onSource);
      };
      await persist();
    },
    async closeBundle() {
      if (!active) return;
      owner.stop();
      state.generation = randomUUID();
      state.clients = {};
      connections.clear();
      await persist();
      if (publication.owner === owner) delete publication.owner;
    },
  };
}