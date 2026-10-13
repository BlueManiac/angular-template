import { execFile, spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { inputMatches, snapshotInputs } from './input-revisions';
import { typecheckPlugin } from '../plugins/typecheck';

const fixtureInputs = { directories: ['src'], files: ['watchtower.config.ts'] };

it('isolates application revisions from unrelated tooling and test inputs', async () => {
  const { viteInputs } = await import('../../vite.config');
  const { vitestInputs, vitestTsconfigs } = await import('../../vitest.config');
  const { default: config } = await import('../../watchtower.config');
  const stylelint = config.plugins.find(plugin => plugin.name === 'stylelint');
  expect(stylelint).toBeDefined();
  expect(config.plugins.find(plugin => plugin.name === 'typecheck')?.accepts?.('vitest.browser.config.ts')).toBe(true);
  expect(vitestTsconfigs).toContain('tsconfig.watchtower.json');
  expect(vitestTsconfigs).toContain('watchtower/tsconfig.spec.json');
  for (const file of ['src/main.ts', 'src/styles.css', 'public/icon.svg', 'index.html', 'watchtower/plugins-vite/client/dev-client-observer.ts']) {
    expect(inputMatches(viteInputs, file), file).toBe(true);
  }
  for (const file of ['src/home.spec.ts', 'watchtower/plugins-vite/client/vite-client-plugin.spec.ts', 'watchtower/plugins/eslint.ts', 'watchtower/core/runner.ts', 'watchtower.config.ts', '.watchtower/vite-server/service.json']) {
    expect(inputMatches(viteInputs, file), file).toBe(false);
  }
  expect(inputMatches(vitestInputs, 'watchtower/core/runner.spec.ts')).toBe(true);
  expect(inputMatches(vitestInputs, 'stylelint.config.json')).toBe(true);
  expect(inputMatches(vitestInputs, 'src/home.browser.spec.ts')).toBe(false);
  expect(inputMatches(vitestInputs, 'watchtower/README.md')).toBe(false);

  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/input-boundary-spec-'));
  try {
    await mkdir(resolve(directory, 'watchtower/plugins'), { recursive: true });
    await mkdir(resolve(directory, 'src'));
    const viteRevision = snapshotInputs(viteInputs, directory).revision;
    const styleRevision = stylelint?.snapshot(directory).revision;
    await writeFile(resolve(directory, 'watchtower/plugins/eslint.ts'), 'export const probe = 1;');
    await writeFile(resolve(directory, 'src/home.spec.ts'), 'export const test = 1;');
    expect(snapshotInputs(viteInputs, directory).revision).toBe(viteRevision);
    expect(stylelint?.snapshot(directory).revision).toBe(styleRevision);
    await writeFile(resolve(directory, 'src/styles.css'), ':root { color: red; }');
    expect(snapshotInputs(viteInputs, directory).revision).not.toBe(viteRevision);
    expect(stylelint?.snapshot(directory).revision).not.toBe(styleRevision);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('fingerprints declared inputs independently of service names and source layout', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/input-spec-'));
  const inputs = { directories: ['feature'], files: ['custom.json'], accepts: (file: string) => file.endsWith('.txt') };
  try {
    await mkdir(resolve(directory, 'feature'));
    await writeFile(resolve(directory, 'feature/owned.txt'), 'first');
    const initial = snapshotInputs(inputs, directory);
    expect(initial.files.get('custom.json')).toBe('missing');
    expect(inputMatches(inputs, 'custom.json')).toBe(true);
    expect(inputMatches(inputs, 'feature/ignored.ts')).toBe(false);
    await writeFile(resolve(directory, 'feature/ignored.ts'), 'unrelated');
    expect(snapshotInputs(inputs, directory).revision).toBe(initial.revision);
    await writeFile(resolve(directory, 'custom.json'), '{}');
    expect(snapshotInputs(inputs, directory).revision).not.toBe(initial.revision);
    await rm(resolve(directory, 'feature/owned.txt'));
    expect(snapshotInputs(inputs, directory).files.has('feature/owned.txt')).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('retains diagnostics across independent application and tooling compiler programs', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-projects-spec-'));
  await mkdir(resolve(directory, 'src'));
  await mkdir(resolve(directory, 'watchtower'));
  const config = (include: string) => JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, types: [] }, include: [include] });
  await writeFile(resolve(directory, 'app.json'), config('src/**/*.ts'));
  await writeFile(resolve(directory, 'tooling.json'), config('watchtower/**/*.ts'));
  await writeFile(resolve(directory, 'src/app.ts'), 'export const app: number = "wrong";');
  await writeFile(resolve(directory, 'watchtower/tool.ts'), 'export const tool: number = "wrong";');
  const inputs = { directories: ['src', 'watchtower'], files: ['app.json', 'tooling.json'] };
  const checker = typecheckPlugin({ tsconfig: ['app.json', 'tooling.json'], inputs });
  const check = (initial: boolean, changedFiles: string[]) => checker.check({
    root: directory,
    inputs: snapshotInputs(inputs, directory),
    initial,
    changedFiles,
  });
  try {
    const initial = await check(true, []);
    expect(initial.diagnostics).toHaveLength(2);
    expect(initial.diagnostics.some(message => message.includes('src/app.ts'))).toBe(true);
    expect(initial.diagnostics.some(message => message.includes('watchtower/tool.ts'))).toBe(true);
    await writeFile(resolve(directory, 'src/app.ts'), 'export const app = 1;');
    const partial = await check(false, ['src/app.ts']);
    expect(partial.diagnostics).toHaveLength(1);
    expect(partial.diagnostics[0]).toContain('watchtower/tool.ts');
    await writeFile(resolve(directory, 'watchtower/tool.ts'), 'export const tool = 2;');
    expect((await check(false, ['watchtower/tool.ts'])).diagnostics).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('shares a process, routes native events, isolates failures and uses configured status revisions', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-spec-'));
  await mkdir(resolve(directory, 'src'));
  for (const name of ['typecheck', 'probe']) await mkdir(resolve(directory, '.watchtower', name), { recursive: true });
  const moduleUrl = (file: string) => pathToFileURL(resolve(file)).href;
  const cli = resolve('watchtower/cli.ts');
  const configuration = JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, types: [] }, include: ['src/**/*.ts'] });
  await writeFile(resolve(directory, 'tsconfig.json'), configuration);
  await writeFile(resolve(directory, 'src/probe.ts'), 'export const value: number = 0;\n');
  await writeFile(resolve(directory, 'src/probe.css'), 'ready');
  await writeFile(resolve(directory, 'watchtower.config.ts'), `
import { appendFile, readFile } from 'node:fs/promises';
import { typecheckPlugin } from '${moduleUrl('watchtower/plugins/typecheck.ts')}';
import { snapshotInputs } from '${moduleUrl('watchtower/core/input-revisions.ts')}';
export default { debounceMs: 10, plugins: [typecheckPlugin({ tsconfig: 'tsconfig.json', inputs: { directories: ['src'], files: ['watchtower.config.ts', 'tsconfig.json'], accepts: file => file.endsWith('.ts') } }), {
  name: 'probe',
  accepts: file => file.endsWith('.css'),
  snapshot: root => snapshotInputs({ directories: ['src'], files: ['watchtower.config.ts'], accepts: file => file.endsWith('.css') }, root),
  async check() {
    const text = await readFile('src/probe.css', 'utf8');
    await appendFile('checks.log', text + '\\n');
    if (text === 'slow') {
      await appendFile('started.log', 'started');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (text === 'throw') throw new Error('probe exception');
    return { diagnostics: text === 'fail' ? ['probe failed'] : [] };
  },
}] };
`);
  const child = spawn('bun', [cli, 'watch'], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const exited = new Promise<void>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', () => resolveExit());
  });
  function settled(name: string, status: string): Promise<{ server: { pid: number }; diagnostics: string[] }> {
    const stateDirectory = resolve(directory, '.watchtower', name);
    const revision = snapshotInputs(name === 'typecheck' ? { ...fixtureInputs, files: ['watchtower.config.ts', 'tsconfig.json'], accepts: file => file.endsWith('.ts') } : { ...fixtureInputs, accepts: file => file.endsWith('.css') }, directory).revision;
    return new Promise((resolveState, reject) => {
      const timer = setTimeout(() => {
        observer.close();
        reject(new Error(`${name} did not reach ${status}\n${output}`));
      }, 8000);
      const check = () => {
        void readFile(resolve(stateDirectory, 'service.json'), 'utf8').then(text => {
          const state = JSON.parse(text) as { status: string; validatedRevision?: string; server: { pid: number }; diagnostics: string[] };
          if (state.status === status && state.validatedRevision === revision) {
            clearTimeout(timer);
            observer.close();
            resolveState(state);
          }
        }).catch(() => undefined);
      };
      const observer = watch(stateDirectory, check);
      check();
    });
  }
  const checks = () => readFile(resolve(directory, 'checks.log'), 'utf8');
  try {
    const [typecheck, probe] = await Promise.all([settled('typecheck', 'ready'), settled('probe', 'ready')]);
    expect(typecheck.server.pid).toBe(probe.server.pid);
    const initial = await checks();
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const value: number = "wrong";\n');
    expect((await settled('typecheck', 'degraded')).diagnostics.some(text => text.includes('TS2322'))).toBe(true);
    expect(await checks()).toBe(initial);

    await writeFile(resolve(directory, 'src/probe.css'), 'fail');
    expect((await settled('probe', 'degraded')).diagnostics).toEqual(['probe failed']);
    await settled('typecheck', 'degraded');
    const execute = promisify(execFile);
    const status = await execute('bun', [cli, 'status', 'probe', '--json'], { cwd: directory }).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'stdout' in error && typeof error.stdout === 'string') return { stdout: error.stdout };
      throw error;
    });
    expect(JSON.parse(status.stdout)).toMatchObject({ status: 'degraded', diagnosticMessages: ['probe failed'] });

    await writeFile(resolve(directory, 'src/probe.css'), 'throw');
    expect((await settled('probe', 'error')).diagnostics).toEqual(['probe exception']);
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const value: number = 1;\n');
    await settled('typecheck', 'ready');
    await settled('probe', 'error');

    await writeFile(resolve(directory, 'src/probe.css'), 'slow');
    await new Promise<void>((resolveStarted, reject) => {
      const timer = setTimeout(() => { observer.close(); reject(new Error('Slow check did not start')); }, 4000);
      const observer = watch(directory, (_event, file) => {
        if (file === 'started.log') { clearTimeout(timer); observer.close(); resolveStarted(); }
      });
      void readFile(resolve(directory, 'started.log')).then(() => { clearTimeout(timer); observer.close(); resolveStarted(); }).catch(() => undefined);
    });
    await writeFile(resolve(directory, 'src/probe.css'), 'ready');
    await settled('probe', 'ready');
    expect((await checks()).trim().split('\n').slice(-2)).toEqual(['slow', 'ready']);

    await mkdir(resolve(directory, 'src/nested'));
    await writeFile(resolve(directory, 'src/nested/new.ts'), 'export const nested: number = "wrong";\n');
    await settled('typecheck', 'degraded');
    await rm(resolve(directory, 'src/nested/new.ts'));
    await settled('typecheck', 'ready');
    await writeFile(resolve(directory, 'src/nested/new.ts'), 'export const nested = 2;\n');
    await settled('typecheck', 'ready');
    await writeFile(resolve(directory, 'src/probe.ts.tmp'), 'export const value: number = "atomic";\n');
    await rename(resolve(directory, 'src/probe.ts.tmp'), resolve(directory, 'src/probe.ts'));
    await settled('typecheck', 'degraded');
    await writeFile(resolve(directory, 'tsconfig.json'), '{invalid');
    await settled('typecheck', 'degraded');
    await writeFile(resolve(directory, 'tsconfig.json'), configuration);
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const value = 3;\n');
    await settled('typecheck', 'ready');
  } finally {
    child.kill('SIGTERM');
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);

it('launches configured external commands, reuses live launchers and shuts down owned peers', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-launch-spec-'));
  await mkdir(resolve(directory, 'src'));
  for (const name of ['probe', 'external']) await mkdir(resolve(directory, '.watchtower', name), { recursive: true });
  const cli = resolve('watchtower/cli.ts');
  const stateUrl = pathToFileURL(resolve('watchtower/core/service-storage.ts')).href;
  const inputsUrl = pathToFileURL(resolve('watchtower/core/input-revisions.ts')).href;
  const external = `import { persistServiceState } from '${stateUrl}';
import { snapshotInputs } from '${inputsUrl}';
const now = new Date().toISOString();
await persistServiceState('external', { status: 'ready', updatedAt: now, validatedRevision: snapshotInputs(${JSON.stringify(fixtureInputs)}).revision, server: { pid: process.pid, heartbeatAt: now }, diagnostics: [] });
setInterval(() => {}, 1000);
process.once('SIGTERM', () => process.exit(0));`;
  await writeFile(resolve(directory, 'watchtower.config.ts'), `import { snapshotInputs } from '${inputsUrl}';
const snapshot = root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root);
export default {
plugins: [{ name: 'probe', snapshot, check: () => ({ diagnostics: [] }) }],
externalServices: [{ name: 'external', snapshot, command: ${JSON.stringify(['bun', '--eval', external])} }],
};`);
  const child = spawn('bun', [cli, 'up'], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const exited = new Promise<void>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', () => resolveExit());
  });
  function settled(name: string): Promise<{ server: { pid: number } }> {
    const stateDirectory = resolve(directory, '.watchtower', name);
    const revision = snapshotInputs(fixtureInputs, directory).revision;
    return new Promise((resolveState, reject) => {
      const timer = setTimeout(() => { observer.close(); reject(new Error(`Launcher did not ready ${name}\n${output}`)); }, 8000);
      const check = () => {
        void readFile(resolve(stateDirectory, 'service.json'), 'utf8').then(text => {
          const state = JSON.parse(text) as { status: string; validatedRevision?: string; server: { pid: number } };
          if (state.status === 'ready' && state.validatedRevision === revision) {
            clearTimeout(timer);
            observer.close();
            resolveState(state);
          }
        }).catch(() => undefined);
      };
      const observer = watch(stateDirectory, check);
      check();
    });
  }
  try {
    const [probe, service] = await Promise.all([settled('probe'), settled('external')]);
    const execute = promisify(execFile);
    const reused = await execute('bun', [cli, 'ensure', '--json'], { cwd: directory });
    expect(reused.stdout.trim().split('\n').map(line => JSON.parse(line) as { pid: number }).map(state => state.pid)).toEqual([probe.server.pid, service.server.pid]);
    await expect(execute('bun', [cli, 'watch'], { cwd: directory })).rejects.toMatchObject({ stderr: expect.stringContaining('already has a live service') });
    expect((await execute('bun', [cli, 'up'], { cwd: directory })).stdout).toContain('Watchtower: reusing probe, external');
    expect((await settled('probe')).server.pid).toBe(probe.server.pid);
    expect((await settled('external')).server.pid).toBe(service.server.pid);
    process.kill(service.server.pid, 'SIGTERM');
    await writeFile(resolve(directory, 'src/next.ts'), 'export const next = 1;\n');
    expect((await settled('probe')).server.pid).toBe(probe.server.pid);
    const partial = spawn('bun', [cli, 'up'], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
    partial.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    partial.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    const partialExited = new Promise<void>((resolveExit, reject) => {
      partial.once('error', reject);
      partial.once('exit', () => resolveExit());
    });
    try {
      const replacement = await settled('external');
      expect(replacement.server.pid).not.toBe(service.server.pid);
      const recovered = await execute('bun', [cli, 'ensure', '--json'], { cwd: directory });
      const states = recovered.stdout.trim().split('\n').map(line => JSON.parse(line) as { service: string; pid: number; status: string });
      expect(states.find(state => state.service === 'probe')).toMatchObject({ pid: probe.server.pid, status: 'ready' });
      expect(states.find(state => state.service === 'external')).toMatchObject({ pid: replacement.server.pid, status: 'ready' });
      partial.kill('SIGINT');
      await partialExited;
      expect(() => process.kill(replacement.server.pid, 0)).toThrow();
      expect(() => process.kill(probe.server.pid, 0)).not.toThrow();
    } finally {
      if (partial.exitCode === null && partial.signalCode === null) partial.kill('SIGTERM');
      await partialExited;
    }
    const revision = snapshotInputs(fixtureInputs, directory).revision;
    const configFile = resolve(directory, 'watchtower.config.ts');
    await writeFile(configFile, `${await readFile(configFile, 'utf8')}\n`);
    expect(snapshotInputs(fixtureInputs, directory).revision).not.toBe(revision);
    await settled('probe');
    expect((await execute('bun', [cli, 'stop'], { cwd: directory })).stdout).toContain('Watchtower: services stopped');
    await exited;
    expect(() => process.kill(probe.server.pid, 0)).toThrow();
    expect(await readdir(resolve(directory, '.watchtower/launchers'))).toEqual([]);
    expect((await execute('bun', [cli, 'stop'], { cwd: directory })).stdout).toContain('Watchtower: services stopped');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);

it('coordinates foreground and background startup and recovers a dead startup lock', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-auto-spec-'));
  await mkdir(resolve(directory, 'src'));
  await mkdir(resolve(directory, '.watchtower'), { recursive: true });
  await writeFile(resolve(directory, 'watchtower.config.ts'), `
import { appendFileSync } from 'node:fs';
import { snapshotInputs } from '${pathToFileURL(resolve('watchtower/core/input-revisions.ts')).href}';
export default { plugins: [{ name: 'probe', snapshot: root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root), check() {
appendFileSync('starts.log', process.pid + '\\n');
return { diagnostics: [] };
} }] };
`);
  const cli = resolve('watchtower/cli.ts');
  const execute = promisify(execFile);
  let pid: number | undefined;
  async function stopped(processId: number): Promise<void> {
    const deadline = Date.now() + 4000;
    while (true) {
      try { process.kill(processId, 0); } catch { return; }
      if (Date.now() > deadline) throw new Error('Auto-started runner did not stop');
      await new Promise(resolveWait => setTimeout(resolveWait, 10));
    }
  }
  try {
    await writeFile(resolve(directory, '.watchtower/start.lock'), JSON.stringify({ pid: 2_147_483_647 }));
    const first = await execute('bun', [cli, 'ensure', '--json'], { cwd: directory });
    const state = JSON.parse(first.stdout) as { pid: number; status: string };
    pid = state.pid;
    expect(state.status).toBe('ready');
    expect((await execute('bun', [cli, 'up'], { cwd: directory })).stdout).toContain('Watchtower: reusing probe');
    expect(() => process.kill(state.pid, 0)).not.toThrow();
    const reused = await Promise.all([execute('bun', [cli, 'ensure', '--json'], { cwd: directory }), execute('bun', [cli, 'ensure', '--json'], { cwd: directory })]);
    expect(reused.map(result => (JSON.parse(result.stdout) as { pid: number }).pid)).toEqual([pid, pid]);
    expect((await readFile(resolve(directory, 'starts.log'), 'utf8')).trim().split('\n')).toEqual([String(pid)]);
    await execute('bun', [cli, 'stop'], { cwd: directory });
    await stopped(pid);
    expect(await readdir(resolve(directory, '.watchtower/launchers'))).toEqual([]);
    pid = undefined;
    await rm(resolve(directory, 'starts.log'));
    const foreground = spawn('bun', [cli, 'up'], { cwd: directory, stdio: 'ignore' });
    const foregroundExited = new Promise<number | null>((resolveExit, reject) => {
      foreground.once('error', reject);
      foreground.once('exit', resolveExit);
    });
    try {
      const concurrent = await Promise.all([execute('bun', [cli, 'ensure', '--json'], { cwd: directory }), execute('bun', [cli, 'ensure', '--json'], { cwd: directory })]);
      const owners = concurrent.map(result => (JSON.parse(result.stdout) as { pid: number }).pid);
      pid = owners[0];
      expect(owners[1]).toBe(pid);
      expect((await readFile(resolve(directory, 'starts.log'), 'utf8')).trim().split('\n')).toEqual([String(pid)]);
    } finally {
      if (foreground.exitCode === null && foreground.signalCode === null) foreground.kill('SIGTERM');
      expect(await foregroundExited).toBe(0);
    }
  } finally {
    if (pid === undefined) {
      const saved = await readFile(resolve(directory, '.watchtower/probe/service.json'), 'utf8').then(text => JSON.parse(text) as { server: { pid: number } }).catch(() => undefined);
      pid = saved?.server.pid;
    }
    if (pid !== undefined) {
      try { process.kill(pid, 'SIGTERM'); } catch { pid = undefined; }
      if (pid !== undefined) await stopped(pid);
    }
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);