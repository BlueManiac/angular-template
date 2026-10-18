import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearTimeout, setTimeout } from 'node:timers';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { snapshotInputs } from './input-revisions';

let directory: string;
const script = fileURLToPath(new URL('../cli.ts', import.meta.url));
const fixtureInputs = { directories: ['src'], files: ['watchtower.config.ts'] };

async function state(status: string, pid = process.pid, revision = snapshotInputs(fixtureInputs, directory).revision, diagnostics: unknown[] = status === 'degraded' ? ['probe failed'] : [], details: { summary?: unknown; url?: string } = {}): Promise<void> {
  const file = resolve(directory, '.watchtower/probe/service.json');
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify({
    status, validatedRevision: revision,
    server: { pid, heartbeatAt: new Date().toISOString(), ...(details.url ? { url: details.url } : {}) },
    diagnostics, ...(details.summary !== undefined ? { summary: details.summary } : {}),
  }));
  await rename(temporary, file);
}

function inspect(json = true, service: string | string[] = 'probe') {
  const child = spawn('bun', [script, 'status', ...typeof service === 'string' ? [service] : service, ...(json ? ['--json'] : [])], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (data: Buffer) => { output += data.toString(); });
  const completed = new Promise<{ code: number | null; output: string }>((resolvePromise, reject) => {
    const deadline = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Status probe timed out'));
    }, 4000);
    child.once('error', reject);
    child.once('close', (code) => {
      clearTimeout(deadline);
      resolvePromise({ code, output });
    });
  });
  return { child, completed };
}

async function browserState(overrides: Record<string, unknown> = {}): Promise<void> {
  await mkdir(resolve(directory, '.watchtower/vite-client'), { recursive: true });
  await writeFile(resolve(directory, '.watchtower/vite-client/state.json'), JSON.stringify({
    generation: 'current',
    server: { pid: process.pid, heartbeatAt: new Date().toISOString() },
    clients: { page: { generation: 'current', coverage: 'observed', route: '/weather', lastSeenAt: new Date().toISOString(), issues: [] } },
    ...overrides,
  }));
}

describe('service status settling', () => {
  beforeEach(async () => {
    await mkdir('.agent', { recursive: true });
    directory = await mkdtemp(resolve('.agent/status-spec-'));
    await mkdir(resolve(directory, '.watchtower/probe'), { recursive: true });
    await mkdir(resolve(directory, 'src'), { recursive: true });
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const probe = 0;');
    await writeFile(resolve(directory, 'watchtower.config.ts'), `
  import { snapshotInputs } from '${new URL('./input-revisions.ts', import.meta.url).href}';
  import { reportBrowserObservations } from '${new URL('../plugins-vite/client/browser-status.ts', import.meta.url).href}';
  export default { plugins: [], statusReporters: [reportBrowserObservations], externalServices: [{ name: 'probe', command: [], snapshot: root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root) }] };
  `);
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('does not return old ready state before a debounced compilation begins', async () => {
    await state('ready');
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const probe = "changed";');
    const { child, completed } = inspect();
    const scheduled = new Promise<void>((resolvePromise, reject) => {
      child.once('spawn', () => {
        setTimeout(() => {
          void state('pending').then(() => {
            setTimeout(() => { void state('degraded').then(resolvePromise, reject); }, 600);
          }, reject);
        }, 200);
      });
    });
    const result = await completed;
    await scheduled;
    expect(JSON.parse(await readFile(resolve(directory, '.watchtower/probe/check.json'), 'utf8'))).toEqual({ revision: snapshotInputs(fixtureInputs, directory).revision });
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ status: 'degraded', diagnostics: 1, diagnosticMessages: ['probe failed'] });
  });

  it('returns immediately for an already-validated healthy service', async () => {
    await state('ready');
    const start = performance.now();
    const result = await inspect().completed;
    expect(performance.now() - start).toBeLessThan(400);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ stateFile: '.watchtower/probe/service.json', status: 'ready', available: true });
  });

  it('does not wait for a dead pending process', async () => {
    await state('pending', 2_147_483_647);
    const result = await inspect().completed;
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ status: 'error', available: false });
  });

  it('prints structured diagnostics without flattening their details', async () => {
    const diagnostics = [{ kind: 'test-failure', message: 'Expected 2, received 1', file: 'probe.spec.ts', testName: 'counter' }];
    await state('degraded', process.pid, snapshotInputs(fixtureInputs, directory).revision, diagnostics);
    const result = await inspect().completed;
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({ diagnostics: 1, diagnosticMessages: diagnostics });
  });

  it('prints a compact healthy summary by default', async () => {
    await state('ready');
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toBe('1/1 services ready\n  READY    probe\nbrowser client count unknown\n  UNKNOWN  no current page observed\n');
    expect(result.output).not.toContain('heartbeatAgeMs');
  });

  it('appends summaries and existing URLs without adding service lines', async () => {
    await state('ready', process.pid, undefined, [], {
      summary: '20 tests (20 passed), 4 files',
      url: 'http://localhost:5173',
    });
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output.split('\n')[1]).toBe('  READY    probe  http://localhost:5173  20 tests (20 passed), 4 files');
    const json = await inspect().completed;
    expect(JSON.parse(json.output)).toMatchObject({
      summary: '20 tests (20 passed), 4 files', url: 'http://localhost:5173',
    });
  });

  it('collapses summary whitespace to keep service details on one line', async () => {
    await state('ready', process.pid, undefined, [], { summary: '  20 tests\n\t(20 passed)\r\n' });
    const result = await inspect(false).completed;
    expect(result.output.split('\n')[1]).toBe('  READY    probe  20 tests (20 passed)');
    expect(result.output.split('\n')[2]).toBe('browser client count unknown');
  });

  it('aligns details using the longest selected service name', async () => {
    const configFile = resolve(directory, 'watchtower.config.ts');
    await writeFile(configFile, (await readFile(configFile, 'utf8')).replace(
      'externalServices: [',
      `externalServices: [{ name: 'vite-server', command: [], snapshot: root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root) }, `,
    ));
    await state('ready', process.pid, undefined, [], { summary: '2 projects' });
    await mkdir(resolve(directory, '.watchtower/vite-server'), { recursive: true });
    await writeFile(resolve(directory, '.watchtower/vite-server/service.json'), JSON.stringify({
      status: 'ready',
      validatedRevision: snapshotInputs(fixtureInputs, directory).revision,
      server: { pid: process.pid, heartbeatAt: new Date().toISOString(), url: 'http://localhost:5173' },
      diagnostics: [],
    }));
    const result = await inspect(false, ['probe', 'vite-server']).completed;
    expect(result.code).toBe(0);
    expect(result.output.split('\n').slice(1, 3)).toEqual([
      '  READY    probe        2 projects',
      '  READY    vite-server  http://localhost:5173',
    ]);
  });

  it('ignores invalid optional summaries without losing service health', async () => {
    await state('ready', process.pid, undefined, [], { summary: 20 });
    const result = await inspect().completed;
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).not.toHaveProperty('summary');
  });

  it('reports only required services when no advisory reporters are configured', async () => {
    const configFile = resolve(directory, 'watchtower.config.ts');
    await writeFile(configFile, (await readFile(configFile, 'utf8')).replace('statusReporters: [reportBrowserObservations], ', ''));
    await state('ready');
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toBe('1/1 services ready\n  READY    probe\n');
  });

  it('passes generic service ownership to configured advisory reporters', async () => {
    const configFile = resolve(directory, 'watchtower.config.ts');
    await writeFile(configFile, (await readFile(configFile, 'utf8')).replace(
      'statusReporters: [reportBrowserObservations]',
      'statusReporters: [context => console.log(JSON.stringify(context))]',
    ));
    await state('ready');
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain(JSON.stringify({ root: directory, services: [{ name: 'probe', pid: process.pid }] }));
  });

  it('retains diagnostic details and state ownership in readable output', async () => {
    await state('degraded', process.pid, snapshotInputs(fixtureInputs, directory).revision, [
      'probe failed',
      { message: 'Expected 2, received 1', file: 'probe.spec.ts', testName: 'counter' },
    ]);
    const result = await inspect(false).completed;
    expect(result.code).toBe(1);
    expect(result.output).toContain('0/1 services ready');
    expect(result.output).toContain('DEGRADED probe');
    expect(result.output).toContain(`State: .watchtower/probe/service.json (PID ${process.pid})`);
    expect(result.output).toContain('probe failed');
    expect(result.output).toContain('probe.spec.ts');
    expect(result.output).toContain('Expected 2, received 1');
  });

  it('shows current browser observations separately from service readiness', async () => {
    await state('ready');
    await browserState();
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain('1/1 services ready');
    expect(result.output).toContain('  READY    probe\n1 browser client connected\n  OK       /weather');
  });

  it('groups routes and marks invalidated pages unknown without reporting their old issues', async () => {
    await state('ready');
    const current = { generation: 'current', coverage: 'observed', lastSeenAt: new Date().toISOString(), issues: [] };
    await browserState({ clients: {
      first: { ...current, route: '/weather' },
      second: { ...current, route: '/users' },
      duplicate: { ...current, route: '/weather' },
      invalidated: { ...current, coverage: 'unknown', route: '/old', issues: [{ kind: 'browser-error', message: 'Old error', count: 1 }] },
    } });
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain('4 browser clients connected\n  OK       /weather\n  OK       /users\n  UNKNOWN  /old');
    expect(result.output).not.toContain('Old error');
  });

  it.each(['UNKNOWN', 'ISSUES'])('uses %s for mixed coverage on one route', async (status) => {
    await state('ready');
    const current = { generation: 'current', coverage: 'observed', lastSeenAt: new Date().toISOString(), issues: [] };
    await browserState({ clients: {
      first: { ...current, route: '/weather', issues: status === 'ISSUES' ? [{ kind: 'browser-error', message: 'Current error', count: 1 }] : [] },
      invalidated: { ...current, coverage: 'unknown', route: '/weather' },
      healthy: { ...current, route: '/users' },
    } });
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain('3 browser clients connected');
    expect(result.output).toContain(`  ${status.padEnd(8)} /weather`);
    expect(result.output).toContain('  OK       /users');
    expect(result.output).not.toContain('  OK       /weather');
  });

  it('rejects observations owned by a different registered Vite server', async () => {
    const configFile = resolve(directory, 'watchtower.config.ts');
    await writeFile(configFile, (await readFile(configFile, 'utf8')).replace("name: 'probe'", "name: 'vite-server'"));
    await state('ready');
    await mkdir(resolve(directory, '.watchtower/vite-server'), { recursive: true });
    await rename(resolve(directory, '.watchtower/probe/service.json'), resolve(directory, '.watchtower/vite-server/service.json'));
    await browserState({ server: { pid: process.ppid, heartbeatAt: new Date().toISOString() } });
    const result = await inspect(false, 'vite-server').completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain('browser client count unknown\n  UNKNOWN  no current page observed');
  });

  it('surfaces browser issues without failing required-service health or altering JSON output', async () => {
    await state('ready');
    await browserState({ clients: { page: {
      generation: 'current', coverage: 'observed', route: '/weather', lastSeenAt: new Date().toISOString(),
      issues: [{ kind: 'unhandled-rejection', message: 'Forecast failed\nNetwork offline', stack: 'at refresh (weather.page.ts:10)', count: 2 }],
    } } });
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain('1/1 services ready');
    expect(result.output).toContain('1 browser client connected\n  ISSUES   /weather');
    expect(result.output).toContain('    unhandled-rejection (2 occurrences)');
    expect(result.output).toContain('    Forecast failed\n    Network offline');
    expect(result.output).toContain('at refresh (weather.page.ts:10)');
    const jsonResult = await inspect().completed;
    expect(jsonResult.code).toBe(0);
    expect(JSON.parse(jsonResult.output)).toMatchObject({ service: 'probe', status: 'ready' });
    expect(jsonResult.output).not.toContain('browser');
  });

  it.each(['stale-server', 'dead-server', 'stale-client', 'old-generation', 'invalidated', 'malformed'])('reports unknown for %s browser observations', async (reason) => {
    await state('ready');
    const old = new Date(Date.now() - 60_000).toISOString();
    if (reason === 'stale-server' || reason === 'dead-server') {
      await browserState({ server: { pid: reason === 'dead-server' ? 2_147_483_647 : process.pid, heartbeatAt: reason === 'stale-server' ? old : new Date().toISOString() } });
    } else {
      await browserState({ clients: { page: {
        generation: reason === 'old-generation' ? 'previous' : 'current',
        coverage: reason === 'invalidated' ? 'unknown' : 'observed', route: '/weather',
        lastSeenAt: reason === 'stale-client' ? old : new Date().toISOString(),
        issues: reason === 'malformed' ? [{ message: 'invalid' }] : [],
      } } });
    }
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain('  UNKNOWN');
    expect(result.output).not.toContain('  OK');
    if (reason === 'stale-server' || reason === 'dead-server') {
      expect(result.output).toContain('browser client count unknown');
    } else {
      expect(result.output).toContain(reason === 'stale-client' ? '0 browser clients connected' : '1 browser client connected');
    }
  });

  it('reports zero connected clients when a live publisher has no pages', async () => {
    await state('ready');
    await browserState({ clients: {} });
    const result = await inspect(false).completed;
    expect(result.code).toBe(0);
    expect(result.output).toContain('0 browser clients connected\n  UNKNOWN  no current page observed');
  });
});

it('rejects HTTP errors when the stress harness checks the final module initializer', async () => {
  const text = await readFile(new URL('../tests/stresstest.mjs', import.meta.url), 'utf8');
  const source = ts.createSourceFile('stress.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'requestHome');
  if (!declaration) throw new Error('Stress harness requestHome function is missing');
  const request = runInNewContext(`${declaration.getText(source)}; requestHome`, {
    ensureRunning: () => undefined,
    restoring: false,
    AbortSignal,
    interruption: new AbortController(),
    fetch: async () => new Response('compile failed', { status: 500 }),
    baseUrl: 'http://localhost',
    home: 'src/home.ts',
    currentStage: 'convergence-storm',
    console: { log: () => undefined },
    assert,
  }) as (expectedInitializer: number) => Promise<unknown>;
  await expect(request(53)).rejects.toThrow('expected initializer requires a successful module response');
});