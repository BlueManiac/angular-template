import { execFile, spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { inputMatches, snapshotInputs } from './input-revisions';
import { stopProcessTree } from './launcher';
import { typecheckPlugin } from '../plugins/typecheck';

const fixtureInputs = { directories: ['src'], files: ['watchtower.config.ts'] };
const windows = process.platform === 'win32';

it.skipIf(!windows)('verifies live, reused and missing Windows process owners in Bun', async () => {
  const moduleUrl = new URL('./processes-windows.ts', import.meta.url).href;
  const script = `
    const { verifyWindowsOwners } = await import(${JSON.stringify(moduleUrl)});
    const pid = Number(process.argv[1]);
    const now = Date.now();
    const result = await verifyWindowsOwners([
      { pid, heartbeatAt: new Date(now).toISOString() },
      { pid, heartbeatAt: new Date(now - 60000).toISOString() },
      { pid: 2147483647, heartbeatAt: new Date(now).toISOString() },
      { pid, heartbeatAt: 'invalid' },
      undefined,
    ]);
    console.log(JSON.stringify(result));
  `;
  const execute = promisify(execFile);
  const bun = (await execute('bun', ['--eval', 'console.log(process.execPath)'])).stdout.trim();
  const { stdout } = await execute(bun, ['--eval', script, String(process.pid)], {
    windowsHide: true, env: { ...process.env, PATH: dirname(bun) },
  });
  expect(JSON.parse(stdout)).toEqual([process.pid, null, null, process.pid, null]);
});

it.skipIf(!windows)('leaves a reused PID alone and starts a replacement service', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-stale-pid-spec-'));
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  const recordedAt = Date.now() - 60_000;
  const execute = promisify(execFile);
  const child = spawn('bun', ['--eval', 'setInterval(() => {}, 1000)'], {
    cwd: directory, windowsHide: true, stdio: 'ignore',
  });
  const exited = new Promise<void>((done, reject) => {
    child.once('error', reject);
    child.once('exit', () => done());
  });
  try {
    const pid = child.pid;
    if (!pid) throw new Error('Unrelated fixture process did not spawn');
    await mkdir(resolve(directory, '.watchtower/launchers'), { recursive: true });
    await mkdir(resolve(directory, '.watchtower/probe'), { recursive: true });
    await writeFile(resolve(directory, 'watchtower.config.ts'), `
export default { plugins: [{
  name: 'probe',
  snapshot: () => ({ revision: 'probe', files: new Map() }),
  check: () => ({ status: 'ready', diagnostics: [] }),
}] };
`);
    await writeFile(resolve(directory, `.watchtower/launchers/${pid}.json`), JSON.stringify({ pid, root: directory, groups: [pid], recordedAt }));
    const stateFile = resolve(directory, '.watchtower/probe/service.json');
    await writeFile(stateFile, JSON.stringify({
      status: 'ready', updatedAt: new Date(recordedAt).toISOString(), diagnostics: [], validatedRevision: 'probe',
      server: { pid, heartbeatAt: new Date(recordedAt).toISOString() },
    }));
    const result = await execute('bun', [cli, 'stop'], { cwd: directory, windowsHide: true });
    expect(result.stderr).toContain(`skipped PID ${pid}`);
    expect(result.stdout).toBe('');
    expect(() => process.kill(pid, 0)).not.toThrow();
    expect(await readdir(resolve(directory, '.watchtower/launchers'))).toEqual([]);
    try {
      const check = await execute('bun', [cli, 'check'], { cwd: directory, windowsHide: true });
      expect(check.stdout).toContain('1/1 services ready');
      expect(JSON.parse(await readFile(stateFile, 'utf8')).server.pid).not.toBe(pid);
      expect(() => process.kill(pid, 0)).not.toThrow();
    } finally {
      await execute('bun', [cli, 'stop'], { cwd: directory, windowsHide: true });
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 30000);

it('fingerprints declared inputs independently of service names and source layout', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/input-spec-'));
  const inputs = { directories: ['feature'], files: ['custom.json'], accepts: (file: string) => file.endsWith('.txt') };
  try {
    await mkdir(resolve(directory, 'feature'));
    await writeFile(resolve(directory, 'feature/owned.txt'), 'first');
    const initial = snapshotInputs(inputs, directory);
    if (windows) {
      const file = resolve(directory, 'feature/owned.txt');
      const timestamp = new Date('2020-01-01T00:00:00Z');
      await utimes(file, timestamp, timestamp);
      expect(snapshotInputs(inputs, directory).revision).toBe(initial.revision);
      await writeFile(file, 'other');
      await utimes(file, timestamp, timestamp);
      expect(snapshotInputs(inputs, directory).revision).not.toBe(initial.revision);
      await writeFile(file, 'first');
    }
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
    expect(initial.summary).toBe('2 projects');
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
  const moduleUrl = (file: string) => new URL(`../${file}`, import.meta.url).href;
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  const configuration = JSON.stringify({ compilerOptions: { strict: true, noEmit: true, skipLibCheck: true, types: [] }, include: ['src/**/*.ts'] });
  await writeFile(resolve(directory, 'tsconfig.json'), configuration);
  await writeFile(resolve(directory, 'src/probe.ts'), 'export const value: number = 0;\n');
  await writeFile(resolve(directory, 'src/probe.css'), 'ready');
  await writeFile(resolve(directory, 'watchtower.config.ts'), `
import { appendFile, readFile } from 'node:fs/promises';
import { typecheckPlugin } from '${moduleUrl('plugins/typecheck.ts')}';
import { snapshotInputs } from '${moduleUrl('core/input-revisions.ts')}';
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
    return { diagnostics: text === 'fail' ? ['probe failed'] : [], summary: '1 file' };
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
  function settled(name: string, status: string): Promise<{ server: { pid: number }; diagnostics: string[]; summary?: string }> {
    const stateDirectory = resolve(directory, '.watchtower', name);
    const revision = snapshotInputs(name === 'typecheck' ? { ...fixtureInputs, files: ['watchtower.config.ts', 'tsconfig.json'], accepts: file => file.endsWith('.ts') } : { ...fixtureInputs, accepts: file => file.endsWith('.css') }, directory).revision;
    return vi.waitFor(async () => {
      const state = JSON.parse(await readFile(resolve(stateDirectory, 'service.json'), 'utf8')) as {
        status: string; validatedRevision?: string; server: { pid: number }; diagnostics: string[]; summary?: string;
      };
      expect(state, output).toMatchObject({ status, validatedRevision: revision });
      return state;
    }, { timeout: 8000 });
  }
  const checks = () => readFile(resolve(directory, 'checks.log'), 'utf8');
  try {
    const [typecheck, probe] = await Promise.all([settled('typecheck', 'ready'), settled('probe', 'ready')]);
    expect(typecheck.server.pid).toBe(probe.server.pid);
    expect(typecheck.summary).toBe('1 project');
    expect(probe.summary).toBe('1 file');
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
    child.kill('SIGTERM');
    await exited;
    expect(output.match(/Watchtower: typecheck ready/g)).toHaveLength(1);
    expect(output.match(/Watchtower: probe ready/g)).toHaveLength(1);
    expect(output).toContain('Watchtower: typecheck degraded');
    expect(output).toContain('Watchtower: probe degraded');
    expect(output).toContain('probe failed');
    expect(output).toContain('Watchtower: probe error');
    expect(output).toContain('probe exception');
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
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  const stateUrl = new URL('./service-storage.ts', import.meta.url).href;
  const inputsUrl = new URL('./input-revisions.ts', import.meta.url).href;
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
  const child = spawn('bun', [cli, 'start', 'probe', 'external'], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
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
    return vi.waitFor(async () => {
      const state = JSON.parse(await readFile(resolve(stateDirectory, 'service.json'), 'utf8')) as { server: { pid: number } };
      expect(state, output).toMatchObject({ status: 'ready', validatedRevision: revision });
      return state;
    }, { timeout: 8000 });
  }
  try {
    const [probe, service] = await Promise.all([settled('probe'), settled('external')]);
    const execute = promisify(execFile);
    const reused = await execute('bun', [cli, 'check', '--json'], { cwd: directory });
    expect(reused.stdout.trim().split('\n').map(line => JSON.parse(line) as { pid: number }).map(state => state.pid)).toEqual([probe.server.pid, service.server.pid]);
    await expect(execute('bun', [cli, 'watch'], { cwd: directory })).rejects.toMatchObject({ stderr: expect.stringContaining('already has a live service') });
    expect((await settled('probe')).server.pid).toBe(probe.server.pid);
    expect((await settled('external')).server.pid).toBe(service.server.pid);
    process.kill(service.server.pid, 'SIGTERM');
    await writeFile(resolve(directory, 'src/next.ts'), 'export const next = 1;\n');
    expect((await settled('probe')).server.pid).toBe(probe.server.pid);
    const partial = spawn('bun', [cli, 'start', 'external'], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
    partial.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    partial.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    const partialExited = new Promise<void>((resolveExit, reject) => {
      partial.once('error', reject);
      partial.once('exit', () => resolveExit());
    });
    try {
      const replacement = await settled('external');
      expect(replacement.server.pid).not.toBe(service.server.pid);
      const recovered = await execute('bun', [cli, 'check', '--json'], { cwd: directory });
      const states = recovered.stdout.trim().split('\n').map(line => JSON.parse(line) as { service: string; pid: number; status: string });
      expect(states.find(state => state.service === 'probe')).toMatchObject({ pid: probe.server.pid, status: 'ready' });
      expect(states.find(state => state.service === 'external')).toMatchObject({ pid: replacement.server.pid, status: 'ready' });
      if (windows) await stopProcessTree(partial.pid!);
      else partial.kill('SIGINT');
      await partialExited;
      expect(() => process.kill(replacement.server.pid, 0)).toThrow();
      expect(() => process.kill(probe.server.pid, 0)).not.toThrow();
    } finally {
      if (partial.pid && partial.exitCode === null && partial.signalCode === null) {
        if (windows) await stopProcessTree(partial.pid);
        else partial.kill('SIGTERM');
      }
      await partialExited;
    }
    const revision = snapshotInputs(fixtureInputs, directory).revision;
    const configFile = resolve(directory, 'watchtower.config.ts');
    await writeFile(configFile, `${await readFile(configFile, 'utf8')}\n`);
    expect(snapshotInputs(fixtureInputs, directory).revision).not.toBe(revision);
    const restarted = await settled('probe');
    const stoppedOutput = (await execute('bun', [cli, 'stop'], { cwd: directory })).stdout;
    expect(stoppedOutput).toContain(`Watchtower: stopped probe (PID ${restarted.server.pid})`);
    expect(stoppedOutput).not.toContain('Watchtower: stopped external');
    expect(stoppedOutput).toContain('Watchtower: stopped launchers');
    await exited;
    expect(() => process.kill(restarted.server.pid, 0)).toThrow();
    expect(() => process.kill(probe.server.pid, 0)).toThrow();
    expect(await readdir(resolve(directory, '.watchtower/launchers'))).toEqual([]);
    expect((await execute('bun', [cli, 'stop'], { cwd: directory })).stdout).toBe('Watchtower: nothing to stop; no configured services or launchers are running\n');
  } finally {
    await promisify(execFile)('bun', [cli, 'stop'], { cwd: directory });
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);

it('waits for a managed start to register before a concurrent check can launch it again', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-start-race-spec-'));
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  const stateUrl = new URL('./service-storage.ts', import.meta.url).href;
  const external = `
import { appendFileSync, existsSync } from 'node:fs';
import { persistServiceState } from '${stateUrl}';
appendFileSync('starts.log', process.pid + '\\n');
while (!existsSync('release-start')) await new Promise(resolve => setTimeout(resolve, 10));
const now = new Date().toISOString();
await persistServiceState('external', { status: 'ready', updatedAt: now, validatedRevision: 'current',
  server: { pid: process.pid, heartbeatAt: now }, diagnostics: [] });
setInterval(() => {}, 1000);
`;
  await writeFile(resolve(directory, 'watchtower.config.ts'), `
import { appendFileSync } from 'node:fs';
appendFileSync('config-loaded.log', 'loaded\\n');
export default { plugins: [], externalServices: [{
  name: 'external', snapshot: () => ({ revision: 'current', files: new Map() }),
  command: ${JSON.stringify(['bun', '--eval', external])},
}] };
`);
  const child = spawn('bun', [cli, 'start', 'external'], { cwd: directory, stdio: 'ignore' });
  const exited = new Promise<void>((done, reject) => {
    child.once('error', reject);
    child.once('exit', () => done());
  });
  const execute = promisify(execFile);
  let checking: Promise<{ stdout: string; stderr: string }> | undefined;
  try {
    await vi.waitFor(async () => expect((await readFile(resolve(directory, 'starts.log'), 'utf8')).trim()).toMatch(/^\d+$/), { timeout: 8000 });
    checking = execute('bun', [cli, 'check', '--json'], { cwd: directory });
    await vi.waitFor(async () => expect((await readFile(resolve(directory, 'config-loaded.log'), 'utf8')).trim().split('\n').length).toBeGreaterThanOrEqual(2), { timeout: 8000 });
    const lock = JSON.parse(await readFile(resolve(directory, '.watchtower/start.lock'), 'utf8')) as { pid: number };
    expect(lock.pid).toBe(child.pid);
    await writeFile(resolve(directory, 'release-start'), '');
    const result = await checking;
    const pid = (JSON.parse(result.stdout) as { pid: number }).pid;
    expect((await readFile(resolve(directory, 'starts.log'), 'utf8')).trim().split('\n')).toEqual([String(pid)]);
    expect(() => process.kill(pid, 0)).not.toThrow();
  } finally {
    await writeFile(resolve(directory, 'release-start'), '');
    await checking?.catch(() => undefined);
    await execute('bun', [cli, 'stop'], { cwd: directory });
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);

it('releases the startup lock when a managed service fails before registering', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-start-failure-spec-'));
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  await writeFile(resolve(directory, 'watchtower.config.ts'), `
export default { plugins: [], externalServices: [{
  name: 'external', snapshot: () => ({ revision: 'current', files: new Map() }),
  command: ${JSON.stringify(['bun', '--eval', 'process.exit(1)'])},
}] };
`);
  try {
    const execute = promisify(execFile);
    await expect(execute('bun', [cli, 'start', 'external'], { cwd: directory, timeout: 8000 }))
      .rejects.toMatchObject({ stderr: expect.stringContaining('did not register') });
    await expect(readFile(resolve(directory, '.watchtower/start.lock'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 12000);

it('waits for the managed startup lock before starting a direct watch', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-watch-race-spec-'));
  await mkdir(resolve(directory, '.watchtower'), { recursive: true });
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  await writeFile(resolve(directory, 'watchtower.config.ts'), `
import { appendFileSync } from 'node:fs';
appendFileSync('config-loaded.log', 'loaded\\n');
export default { plugins: [{
  name: 'probe', snapshot: () => ({ revision: 'current', files: new Map() }),
  check: () => ({ diagnostics: [] }),
}] };
`);
  const lock = resolve(directory, '.watchtower/start.lock');
  await writeFile(lock, JSON.stringify({ pid: process.pid }));
  let ownsLock = true;
  const child = spawn('bun', [cli, 'watch'], { cwd: directory, stdio: 'ignore' });
  const exited = new Promise<void>((done, reject) => {
    child.once('error', reject);
    child.once('exit', () => done());
  });
  const execute = promisify(execFile);
  try {
    await vi.waitFor(async () => expect(await readFile(resolve(directory, 'config-loaded.log'), 'utf8')).toContain('loaded'), { timeout: 8000 });
    await new Promise(resolveWait => setTimeout(resolveWait, 300));
    await expect(readFile(resolve(directory, '.watchtower/probe/service.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await rm(lock);
    ownsLock = false;
    await vi.waitFor(async () => {
      const state = JSON.parse(await readFile(resolve(directory, '.watchtower/probe/service.json'), 'utf8')) as { server: { pid: number } };
      expect(state.server.pid).toBe(child.pid);
    }, { timeout: 8000 });
    const result = await execute('bun', [cli, 'check', '--json'], { cwd: directory });
    expect(JSON.parse(result.stdout)).toMatchObject({ pid: child.pid, status: 'ready' });
  } finally {
    if (ownsLock) await rm(lock, { force: true });
    await execute('bun', [cli, 'stop'], { cwd: directory });
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);

it('starts opt-in external services only when selected, reuses them and stops them with foreground services', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-opt-in-spec-'));
  await mkdir(resolve(directory, 'src'));
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  const inputsUrl = new URL('./input-revisions.ts', import.meta.url).href;
  const stateUrl = new URL('./service-storage.ts', import.meta.url).href;
  const service = `import { appendFileSync } from 'node:fs';
import { persistServiceState } from '${stateUrl}';
import { snapshotInputs } from '${inputsUrl}';
appendFileSync('optional-starts.log', process.pid + '\\n');
const now = new Date().toISOString();
await persistServiceState('optional', { status: 'ready', updatedAt: now,
validatedRevision: snapshotInputs(${JSON.stringify(fixtureInputs)}).revision,
server: { pid: process.pid, heartbeatAt: now }, diagnostics: [] });
setInterval(() => {}, 1000);
process.once('SIGTERM', () => process.exit(0));`;
  const external = `const child = Bun.spawn([process.execPath, '--eval', ${JSON.stringify(service)}], { stdout: 'inherit', stderr: 'inherit' });
await child.exited;`;
  await writeFile(resolve(directory, 'watchtower.config.ts'), `import { snapshotInputs } from '${inputsUrl}';
const snapshot = root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root);
export default {
plugins: [{ name: 'probe', snapshot, check: () => ({ diagnostics: [] }) }],
externalServices: [{ name: 'optional', autoStart: false, snapshot, command: ${JSON.stringify(['bun', '--eval', external])} }],
};`);
  const execute = promisify(execFile);
  let foreground: ReturnType<typeof spawn> | undefined;
  let exited: Promise<unknown> | undefined;
  try {
    const records = (stdout: string) => stdout.trim().split('\n').map(line => {
      const record = JSON.parse(line) as { service: string; pid: number };
      return { service: record.service, pid: record.pid };
    });
    const initial = records((await execute('bun', [cli, 'check', '--json'], { cwd: directory })).stdout);
    expect(initial.map(record => record.service)).toEqual(['probe']);
    await expect(readFile(resolve(directory, 'optional-starts.log'))).rejects.toMatchObject({ code: 'ENOENT' });
    await writeFile(resolve(directory, '.watchtower/launcher.log'), 'existing-service-output\n');
    foreground = spawn('bun', [cli, 'up'], { cwd: directory, stdio: 'ignore' });
    exited = new Promise<void>((resolveExit, reject) => {
      foreground?.once('error', reject);
      foreground?.once('exit', () => resolveExit());
    });
    const selected = await Promise.all([
      execute('bun', [cli, 'check', 'optional', '--json'], { cwd: directory }),
      execute('bun', [cli, 'check', 'optional', '--json'], { cwd: directory }),
    ]);
    const optional = records(selected[0]!.stdout);
    expect(optional.map(record => record.service)).toEqual(['optional']);
    expect(records(selected[1]!.stdout)).toEqual(optional);
    expect((await readFile(resolve(directory, 'optional-starts.log'), 'utf8')).trim().split('\n')).toEqual([String(optional[0]!.pid)]);
    expect(await readFile(resolve(directory, '.watchtower/launcher.log'), 'utf8')).toContain('existing-service-output');
    expect(records((await execute('bun', [cli, 'check', '--json'], { cwd: directory })).stdout)).toEqual(initial);
    if (windows) await execute('bun', [cli, 'stop'], { cwd: directory });
    else foreground.kill('SIGINT');
    await exited;
    for (const { pid } of [...initial, ...optional]) expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    await execute('bun', [cli, 'stop'], { cwd: directory });
    if (foreground && foreground.exitCode === null && foreground.signalCode === null) foreground.kill('SIGTERM');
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
import { snapshotInputs } from '${new URL('./input-revisions.ts', import.meta.url).href}';
export default { plugins: [{ name: 'probe', snapshot: root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root), check() {
appendFileSync('starts.log', process.pid + '\\n');
return { diagnostics: process.execArgv.includes('--watch') ? ['Unexpected Bun import watcher'] : [] };
} }] };
`);
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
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
    const logFile = resolve(directory, '.watchtower/launcher.log');
    await writeFile(logFile, 'previous-session-output\n');
    await writeFile(resolve(directory, '.watchtower/start.lock'), JSON.stringify({ pid: 2_147_483_647 }));
    const first = await execute('bun', [cli, 'check', '--json'], { cwd: directory });
    const state = JSON.parse(first.stdout) as { pid: number; status: string };
    pid = state.pid;
    expect(state.status).toBe('ready');
    expect(await readFile(logFile, 'utf8')).not.toContain('previous-session-output');
    await writeFile(logFile, 'current-session-output\n', { flag: 'a' });
    expect(() => process.kill(state.pid, 0)).not.toThrow();
    const reused = await Promise.all([execute('bun', [cli, 'check', '--json'], { cwd: directory }), execute('bun', [cli, 'check', '--json'], { cwd: directory })]);
    expect(reused.map(result => (JSON.parse(result.stdout) as { pid: number }).pid)).toEqual([pid, pid]);
    expect(await readFile(logFile, 'utf8')).toContain('current-session-output');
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
      const concurrent = await Promise.all([execute('bun', [cli, 'check', '--json'], { cwd: directory }), execute('bun', [cli, 'check', '--json'], { cwd: directory })]);
      const owners = concurrent.map(result => (JSON.parse(result.stdout) as { pid: number }).pid);
      pid = owners[0];
      expect(owners[1]).toBe(pid);
      const log = await readFile(logFile, 'utf8');
      expect(log).not.toContain('current-session-output');
      expect(log).toContain('Watchtower: probe ready');
      expect(log).not.toContain('is not in the project directory and will not be watched');
      expect((await readFile(resolve(directory, 'starts.log'), 'utf8')).trim().split('\n')).toEqual([String(pid)]);
    } finally {
      if (windows) await execute('bun', [cli, 'stop'], { cwd: directory });
      else if (foreground.exitCode === null && foreground.signalCode === null) foreground.kill('SIGTERM');
      expect(await foregroundExited).toBe(0);
    }
  } finally {
    await execute('bun', [cli, 'stop'], { cwd: directory });
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);

it.each([
  { color: undefined, noColor: undefined, expectedColor: '1' },
  { color: '0', noColor: undefined, expectedColor: '0' },
  { color: undefined, noColor: '1', expectedColor: undefined },
  { color: '3', noColor: undefined, expectedColor: '3' },
])('preserves background output and color preferences ($color, $noColor) and stops reused peers', async ({ color, noColor, expectedColor }) => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/watchtower-attach-spec-'));
  const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
  const execute = promisify(execFile);
  await mkdir(resolve(directory, 'src'));
  await writeFile(resolve(directory, 'src/probe.ts'), 'initial');
  const external = `
import { persistServiceState } from '${new URL('./service-storage.ts', import.meta.url).href}';
import { snapshotInputs } from '${new URL('./input-revisions.ts', import.meta.url).href}';
const now = new Date().toISOString();
await persistServiceState('external', { status: 'ready', updatedAt: now, validatedRevision: snapshotInputs(${JSON.stringify(fixtureInputs)}).revision, server: { pid: process.pid, heartbeatAt: now }, diagnostics: [] });
const green = process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0' && process.env.NO_COLOR === undefined;
const paint = text => green ? '\\x1b[32m' + text + '\\x1b[0m' : text;
console.log('force-color:' + (process.env.FORCE_COLOR ?? 'unset'));
console.log(paint('external-startup-output'));
setInterval(() => console.error(paint('external-live-output')), 100);
`;
  await writeFile(resolve(directory, 'watchtower.config.ts'), `
import { readFile } from 'node:fs/promises';
import { snapshotInputs } from '${new URL('./input-revisions.ts', import.meta.url).href}';
const snapshot = root => snapshotInputs(${JSON.stringify(fixtureInputs)}, root);
export default {
  plugins: [{ name: 'probe', snapshot, async check() {
    console.log('probe-output:' + await readFile('src/probe.ts', 'utf8'));
    return { diagnostics: [] };
  } }],
  externalServices: [{ name: 'external', snapshot, command: ${JSON.stringify(['bun', '--eval', external])} }],
};
`);
  let attached: ReturnType<typeof spawn> | undefined;
  let exited: Promise<number | null> | undefined;
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color' };
    delete env.FORCE_COLOR;
    delete env.NO_COLOR;
    if (color !== undefined) env.FORCE_COLOR = color;
    if (noColor !== undefined) env.NO_COLOR = noColor;
    const initial = await execute('bun', [cli, 'check', '--json'], { cwd: directory, env });
    const states = initial.stdout.trim().split('\n').map(line => JSON.parse(line) as { pid: number });
    const externalState = states[1];
    if (!externalState) throw new Error('External fixture service did not register');
    const logFile = resolve(directory, '.watchtower/launcher.log');
    await writeFile(logFile, 'partial-recovery-marker\n', { flag: 'a' });
    process.kill(externalState.pid, 'SIGTERM');
    const deadline = Date.now() + 4000;
    while (true) {
      try { process.kill(externalState.pid, 0); } catch { break; }
      if (Date.now() >= deadline) throw new Error('External fixture service did not stop');
      await new Promise(resolveWait => setTimeout(resolveWait, 10));
    }
    const recovered = await execute('bun', [cli, 'check', '--json'], { cwd: directory, env });
    const recoveredStates = recovered.stdout.trim().split('\n').map(line => JSON.parse(line) as { pid: number });
    expect(recoveredStates[0]?.pid).toBe(states[0]?.pid);
    expect(recoveredStates[1]?.pid).not.toBe(externalState.pid);
    states.splice(0, states.length, ...recoveredStates);
    expect(await readFile(logFile, 'utf8')).toContain('partial-recovery-marker');
    await writeFile(resolve(directory, 'package.json'), JSON.stringify({
      scripts: { dev: 'bun run watchtower:watch', 'watchtower:watch': `bun "${cli}" up` },
    }));
    attached = spawn('bun', ['run', 'dev'], {
      cwd: directory, detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    attached.stdout?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    attached.stderr?.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    exited = new Promise((resolveExit, reject) => {
      attached?.once('error', reject);
      attached?.once('exit', resolveExit);
    });
    const observed = async (text: string) => {
      const deadline = Date.now() + 5000;
      while (!output.includes(text)) {
        if (Date.now() >= deadline) throw new Error(`Missing attached output: ${text}\n${output}`);
        await new Promise(resolveWait => setTimeout(resolveWait, 10));
      }
    };
    await observed('Watchtower: reusing probe, external');
    await observed('probe-output:initial');
    await observed('external-startup-output');
    await observed(`force-color:${expectedColor ?? 'unset'}`);
    const colored = expectedColor !== undefined && expectedColor !== '0';
    if (colored) await observed('\x1b[32mexternal-startup-output\x1b[0m');
    else expect(output).not.toContain('\x1b[32mexternal-startup-output');
    output = '';
    await writeFile(resolve(directory, 'src/probe.ts'), 'changed');
    await observed('probe-output:changed');
    await observed('external-live-output');
    if (colored) await observed('\x1b[32mexternal-live-output\x1b[0m');
    const owners = await Promise.all(['probe', 'external'].map(async name =>
      JSON.parse(await readFile(resolve(directory, '.watchtower', name, 'service.json'), 'utf8')) as { server: { pid: number } }));
    expect(owners.map(state => state.server.pid)).toEqual(states.map(state => state.pid));
    expect(attached.exitCode).toBeNull();
    if (!attached.pid) throw new Error('Foreground fixture did not start');
    if (windows) {
      expect((await execute('bun', [cli, 'stop'], { cwd: directory })).stdout).toContain('Watchtower: stopped probe');
    } else {
      process.kill(-attached.pid, 'SIGINT');
      await observed('Watchtower: stopped probe');
    }
    await exited;
    for (const state of states) expect(() => process.kill(state.pid, 0)).toThrow();
    expect(await readdir(resolve(directory, '.watchtower/launchers'))).toEqual([]);
  } finally {
    if (attached && attached.exitCode === null && attached.signalCode === null) attached.kill('SIGTERM');
    if (exited) await exited;
    await execute('bun', [cli, 'stop'], { cwd: directory });
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);