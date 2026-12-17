import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin, ViteDevServer, WebSocketClient } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseClientReport, type ClientReport } from './client-protocol';
import { watchtowerClientPlugin, type ClientRuntimeState } from './vite-client-plugin';

vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue('export function startDevClientObserver(bootstrap: { generation: string }): void { void bootstrap; }'),
  writeFile: vi.fn().mockResolvedValue(undefined),
  rename: vi.fn().mockResolvedValue(undefined),
}));

let plugin: Plugin;
let transport: EventEmitter & { send: ReturnType<typeof vi.fn> };
let watcher: EventEmitter;
let connection: WebSocketClient;
let sessionId: string;
let generation: string;
const accepts = (file: string) => ['src/', 'watchtower/', 'public/'].some(directory => file.startsWith(directory));

function state(): ClientRuntimeState {
  return JSON.parse(String(vi.mocked(writeFile).mock.lastCall?.[1])) as ClientRuntimeState;
}

function report(type: ClientReport['type'], values: Partial<ClientReport> = {}) {
  transport.emit('watchtower:client-report', { sessionId, generation, navigation: 0, route: '/', type, ...values }, connection);
}

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

describe('client report validation', () => {
  const report: ClientReport = {
    sessionId: randomUUID(),
    generation: randomUUID(),
    navigation: 0,
    type: 'page-observed',
    route: '/',
  };

  it('accepts bounded fields and strips unknown properties', () => {
    const bounded = {
      ...report,
      navigation: Number.MAX_SAFE_INTEGER,
      route: '/'.repeat(2048),
      message: 'a'.repeat(8000),
      stack: 'a'.repeat(32000),
    };
    expect(parseClientReport({ ...bounded, extra: 'ignored' })).toEqual(bounded);
    expect(parseClientReport({ ...report, message: '', stack: '' })).toEqual({ ...report, message: '', stack: '' });
  });

  it.each([
    'page-observed', 'navigation', 'page-hidden', 'client-heartbeat',
    'browser-error', 'console-error', 'console-warn', 'unhandled-rejection',
  ])('accepts the %s report type', type => {
    expect(parseClientReport({ ...report, type })?.type).toBe(type);
  });

  it('accepts nil, max and mixed-case UUIDs', () => {
    expect(parseClientReport({ ...report, sessionId: '00000000-0000-0000-0000-000000000000' })).toBeDefined();
    expect(parseClientReport({ ...report, generation: 'ffffffff-ffff-ffff-ffff-ffffffffffff' })).toBeDefined();
    expect(parseClientReport({ ...report, sessionId: report.sessionId.toUpperCase() })).toBeDefined();
  });

  it.each([null, undefined, [], 0, 'report', {}])('rejects non-report payloads: %j', value => {
    expect(parseClientReport(value)).toBeUndefined();
  });

  it.each([
    { sessionId: '__proto__' },
    { generation: '01234567-89ab-0def-8123-456789abcdef' },
    { sessionId: '01234567-89ab-4def-7123-456789abcdef' },
    { type: 'unknown' },
    { navigation: -1 },
    { navigation: 0.5 },
    { navigation: '0' },
    { navigation: NaN },
    { navigation: Infinity },
    { navigation: Number.MAX_SAFE_INTEGER + 1 },
    { route: '' },
    { route: '/'.repeat(2049) },
    { route: null },
    { message: 'a'.repeat(8001) },
    { message: 1 },
    { stack: 'a'.repeat(32001) },
    { stack: null },
  ])('rejects invalid fields in case %#', fields => {
    expect(parseClientReport({ ...report, ...fields })).toBeUndefined();
  });
});

describe('optional browser observations', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    transport = Object.assign(new EventEmitter(), { send: vi.fn() });
    watcher = new EventEmitter();
    connection = { socket: new EventEmitter(), send: vi.fn() } as unknown as WebSocketClient;
    sessionId = randomUUID();
    plugin = watchtowerClientPlugin(accepts);
    expect(plugin.name).toBe('vite-client');
    if (typeof plugin.configureServer !== 'function') throw new Error('Missing client setup hook');
    await plugin.configureServer.call({} as never, { config: { root: process.cwd() }, ws: transport, watcher } as unknown as ViteDevServer);
    generation = state().generation;
    transport.emit('connection', connection.socket);
  });

  afterEach(async () => {
    if (typeof plugin.closeBundle === 'function') await plugin.closeBundle.call({} as never, {} as never);
    vi.useRealTimers();
  });

  it('starts unknown and keeps browser reports separate from service health', async () => {
    expect(state().status).toBe('unknown');
    report('client-heartbeat');
    await flush();
    expect(state().clients).toEqual({});
    report('browser-error', { message: 'Startup failed' });
    report('page-observed');
    await flush();
    expect(state().status).toBe('issues');
    expect(state().clients[sessionId]?.issues[0]?.message).toBe('Startup failed');
    expect(state()).not.toHaveProperty('validatedRevision');
    expect(vi.mocked(writeFile).mock.calls.every(([file]) => String(file).replaceAll('\\', '/').includes('.watchtower/vite-client/state.json'))).toBe(true);
  });

  it('invalidates on source updates and rejects old or relabelled page reports', async () => {
    report('page-observed');
    report('browser-error', { message: 'Old failure' });
    await flush();
    watcher.emit('all', 'change', resolve('src/main.ts'));
    await flush();
    expect(state().status).toBe('unknown');
    expect(state().clients[sessionId]?.issues).toEqual([]);
    expect(state().generation).not.toBe(generation);
    report('client-heartbeat');
    report('browser-error', { message: 'Delayed failure' });
    report('page-observed', { generation: state().generation });
    await flush();
    expect(state().status).toBe('unknown');
    expect(state().clients[sessionId]?.coverage).toBe('unknown');
    report('page-observed', { generation: state().generation, sessionId: randomUUID() });
    await flush();
    expect(state().status).toBe('observed');
  });

  it('expires prior-route issues and ignores delayed navigation reports', async () => {
    report('page-observed');
    report('browser-error', { message: 'Previous route failed' });
    report('navigation', { navigation: 1, route: '/users' });
    await flush();
    expect(state().status).toBe('unknown');
    report('browser-error', { message: 'Delayed previous route' });
    report('page-observed', { navigation: 1, route: '/users' });
    await flush();
    expect(state().clients[sessionId]).toMatchObject({ route: '/users', coverage: 'observed', issues: [] });
  });

  it('does not treat heartbeats or invalid reports as observed coverage', async () => {
    transport.emit('watchtower:client-report', { sessionId: '__proto__', generation, navigation: 0, route: '/', type: 'page-observed' }, connection);
    report('client-heartbeat');
    await flush();
    expect(state().status).toBe('unknown');
    report('page-observed');
    await flush();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(state().status).toBe('unknown');
    report('client-heartbeat');
    await flush();
    expect(state().clients).toEqual({});
  });

  it('removes observations on socket disconnect and page hiding', async () => {
    report('page-observed');
    await flush();
    transport.emit('vite:client:disconnect', undefined, connection);
    await flush();
    expect(state().status).toBe('unknown');
    expect(state().clients).toEqual({});
    report('page-observed');
    report('page-hidden');
    await flush();
    expect(state().clients).toEqual({});
  });

  it('retains context freshness after removing a hidden observation', async () => {
    report('navigation', { navigation: 1, route: '/users' });
    report('page-observed', { navigation: 1, route: '/users' });
    report('page-hidden', { navigation: 1, route: '/users' });
    report('page-observed');
    await flush();
    expect(state().clients).toEqual({});
    watcher.emit('all', 'change', resolve('src/main.ts'));
    await flush();
    report('page-observed', { generation: state().generation, navigation: 1, route: '/users' });
    await flush();
    expect(state().status).toBe('unknown');
    expect(state().clients).toEqual({});
  });

  it('creates a new generation for a new server instance and cleans subscriptions', async () => {
    report('page-observed');
    await flush();
    if (typeof plugin.closeBundle !== 'function') throw new Error('Missing client cleanup hook');
    await plugin.closeBundle.call({} as never, {} as never);
    expect(state().status).toBe('unknown');
    expect(state().generation).not.toBe(generation);
    expect(watcher.listenerCount('all')).toBe(0);
    expect(transport.listenerCount('watchtower:client-report')).toBe(0);
    expect(transport.listenerCount('vite:client:disconnect')).toBe(0);
  });

  it('replaces previous publishers without leaving timers or subscriptions', async () => {
    report('page-observed');
    await flush();
    const replacement = watchtowerClientPlugin(accepts);
    if (typeof replacement.configureServer !== 'function' || typeof replacement.closeBundle !== 'function') throw new Error('Missing client lifecycle hooks');
    try {
      await replacement.configureServer.call({} as never, { config: { root: process.cwd() }, ws: transport, watcher } as unknown as ViteDevServer);
      const replacementGeneration = state().generation;
      expect(replacementGeneration).not.toBe(generation);
      expect(watcher.listenerCount('all')).toBe(1);
      expect(transport.listenerCount('watchtower:client-report')).toBe(1);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(state().generation).toBe(replacementGeneration);
      expect(state().status).toBe('unknown');
      if (typeof plugin.closeBundle === 'function') await plugin.closeBundle.call({} as never, {} as never);
      expect(state().generation).toBe(replacementGeneration);
    } finally { await replacement.closeBundle.call({} as never, {} as never); }
  });

  it('injects an external module with an immutable document generation', async () => {
    const html = plugin.transformIndexHtml;
    if (!html || typeof html === 'function' || !('handler' in html) || typeof plugin.load !== 'function') throw new Error('Missing client injection hooks');
    const tags = await html.handler.call({} as never, '', {} as never);
    if (!Array.isArray(tags)) throw new Error('Expected injected script tags');
    const source = tags[0]?.attrs?.['src'];
    expect(source).toBe(`/@id/__x00__virtual:watchtower-client-observer?generation=${generation}`);
    watcher.emit('all', 'change', resolve('src/main.ts'));
    await flush();
    const addWatchFile = vi.fn();
    const code = await plugin.load.call({ addWatchFile } as never, `\0virtual:watchtower-client-observer?generation=${generation}`, {} as never);
    const observerFile = fileURLToPath(new URL('./dev-client-observer.ts', import.meta.url));
    expect(addWatchFile).toHaveBeenCalledWith(observerFile);
    expect(readFile).toHaveBeenCalledWith(observerFile, 'utf8');
    expect(code).toContain(JSON.stringify({ generation }));
    expect(code).not.toContain('bootstrap:');
    expect(state().generation).not.toBe(generation);
  });
});