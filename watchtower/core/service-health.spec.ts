import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { clearTimeout, setTimeout } from 'node:timers';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { snapshotInputs } from './input-revisions';

let directory: string;
const script = resolve('watchtower/cli.ts');
const fixtureInputs = { directories: ['src'], files: ['watchtower.config.ts'] };

async function state(status: string, pid = process.pid, revision = snapshotInputs(fixtureInputs, directory).revision, diagnostics: unknown[] = status === 'degraded' ? ['probe failed'] : []): Promise<void> {
  const file = resolve(directory, '.watchtower/probe/service.json');
  const temporary = `${file}.tmp`;
  await writeFile(temporary, JSON.stringify({ status, validatedRevision: revision, server: { pid, heartbeatAt: new Date().toISOString() }, diagnostics }));
  await rename(temporary, file);
}

function inspect(json = true) {
  const child = spawn('bun', [script, 'status', 'probe', ...(json ? ['--json'] : [])], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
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

describe('service status settling', () => {
  beforeEach(async () => {
    await mkdir('.agent', { recursive: true });
    directory = await mkdtemp(resolve('.agent/status-spec-'));
    await mkdir(resolve(directory, '.watchtower/probe'), { recursive: true });
    await mkdir(resolve(directory, 'src'), { recursive: true });
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const probe = 0;');
    await writeFile(resolve(directory, 'watchtower.config.ts'), `
  import { snapshotInputs } from '${pathToFileURL(resolve('watchtower/core/input-revisions.ts')).href}';
  export default { plugins: [], externalServices: [{ name: 'probe', command: [], snapshot: root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root) }] };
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
    expect(result.output).toBe('Watchtower: 1/1 services ready\n  READY    probe\n');
    expect(result.output).not.toContain('heartbeatAgeMs');
  });

  it('retains diagnostic details and state ownership in readable output', async () => {
    await state('degraded', process.pid, snapshotInputs(fixtureInputs, directory).revision, [
      'probe failed',
      { message: 'Expected 2, received 1', file: 'probe.spec.ts', testName: 'counter' },
    ]);
    const result = await inspect(false).completed;
    expect(result.code).toBe(1);
    expect(result.output).toContain('Watchtower: 0/1 services ready');
    expect(result.output).toContain('DEGRADED probe');
    expect(result.output).toContain(`State: .watchtower/probe/service.json (PID ${process.pid})`);
    expect(result.output).toContain('probe failed');
    expect(result.output).toContain('probe.spec.ts');
    expect(result.output).toContain('Expected 2, received 1');
  });
});

it('rejects HTTP errors when the stress harness checks the final module initializer', async () => {
  const text = await readFile(resolve('watchtower/tests/stresstest.mjs'), 'utf8');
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