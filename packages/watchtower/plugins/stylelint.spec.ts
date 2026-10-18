import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { expect, it } from 'vitest';
import { snapshotInputs } from '../core/input-revisions';
const stylelintInputs = { directories: ['src'], files: ['stylelint.config.json'], accepts: (file: string) => file.endsWith('.css') };

it('isolates CSS checks, retains unrelated errors, reloads config and runtime code', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/stylelint-spec-'));
  const stateDirectory = resolve(directory, '.watchtower/stylelint');
  await mkdir(stateDirectory, { recursive: true });
  await mkdir(resolve(directory, 'src'));
  const plugin = resolve(directory, 'record.mjs');
  await writeFile(plugin, `
import { appendFileSync } from 'node:fs';
import stylelint from '${import.meta.resolve('stylelint')}';
const rule = () => (_root, result) => appendFileSync('linted-files.log', result.opts.from + '\\n');
rule.ruleName = 'probe/record';
rule.messages = {};
export default stylelint.createPlugin(rule.ruleName, rule);
`);
  const configuration = (named = false) => JSON.stringify({
    plugins: [plugin],
    rules: { 'probe/record': true, 'color-no-invalid-hex': true, ...(named ? { 'color-named': 'never' } : {}) },
  });
  await writeFile(resolve(directory, 'stylelint.config.json'), configuration());
  await writeFile(resolve(directory, 'src/probe.css'), '.probe { color: red; }\n');
  await writeFile(resolve(directory, 'src/other.css'), '.other { color: blue; }\n');
  await writeFile(resolve(directory, 'src/probe.ts'), 'export const probe = 0;\n');
  const entry = resolve(directory, 'runtime.ts');
  const runner = new URL('../index.ts', import.meta.url).href;
  const checker = new URL('./stylelint.ts', import.meta.url).href;
  const runtime = (version: number) => `import { runWatchtower } from '${runner}';\nimport { stylelintPlugin } from '${checker}';\nawait runWatchtower({ plugins: [stylelintPlugin({ configFile: 'stylelint.config.json', files: 'src/**/*.css', inputs: { directories: ['src'], files: ['stylelint.config.json'], accepts: file => file.endsWith('.css') } })] });\nconsole.log('Runtime version ${version}');\n`;
  await writeFile(entry, runtime(1));
  const child = spawn('bun', ['--watch', entry], { cwd: directory, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const exited = new Promise<number | null>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', resolveExit);
  });
  function settled(status: string, runtimeVersion = 1, minimumChecks = 0): Promise<{ diagnostics: string[]; summary?: string }> {
    const revision = snapshotInputs(stylelintInputs, directory).revision;
    return new Promise((resolveState, reject) => {
      const timer = setTimeout(() => {
        observer.close();
        reject(new Error(`Stylelint fixture did not reach ${status}\n${output}`));
      }, 5000);
      const check = () => {
        void readFile(resolve(stateDirectory, 'service.json'), 'utf8').then(async text => {
          const state = JSON.parse(text) as { status: string; validatedRevision?: string; diagnostics: string[] };
          const checks = minimumChecks > 0 ? (await tracked()).length : 0;
          if (state.status === status && state.validatedRevision === revision && output.includes(`Runtime version ${runtimeVersion}`) && checks >= minimumChecks) {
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
  const tracked = async () => (await readFile(resolve(directory, 'linted-files.log'), 'utf8'))
    .trim().split('\n').map(file => relative(directory, file));
  try {
    expect((await settled('ready')).summary).toBe('2 files');
    const initial = await tracked();
    expect(initial.sort()).toEqual(['src/other.css', 'src/probe.css']);
    const revision = snapshotInputs(stylelintInputs, directory).revision;
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const probe = 1;\n');
    expect(snapshotInputs(stylelintInputs, directory).revision).toBe(revision);

    await writeFile(resolve(directory, 'src/probe.css'), '.probe { color: #invalid; }\n');
    expect((await settled('degraded')).diagnostics.some(message => message.includes('color-no-invalid-hex'))).toBe(true);
    const local = await tracked();
    expect((await settled('degraded')).summary).toBe('2 files');
    expect(local.slice(initial.length)).toEqual(['src/probe.css']);
    await writeFile(resolve(directory, 'src/other.css'), '.other { color: green; }\n');
    expect((await settled('degraded')).diagnostics.some(message => message.includes('src/probe.css'))).toBe(true);
    const unrelated = await tracked();
    expect(unrelated.slice(local.length)).toEqual(['src/other.css']);
    await rm(resolve(directory, 'src/probe.css'));
    expect((await settled('ready')).summary).toBe('1 file');
    expect(await tracked()).toEqual(unrelated);
    await writeFile(resolve(directory, 'src/probe.css'), '.probe { color: #invalid; }\n');
    await settled('degraded');
    await writeFile(resolve(directory, 'src/probe.css'), '.probe { color: red; }\n');
    await settled('ready');

    await writeFile(resolve(directory, 'stylelint.config.json'), configuration(true));
    expect((await settled('degraded')).diagnostics.some(message => message.includes('color-named'))).toBe(true);
    await writeFile(resolve(directory, 'stylelint.config.json'), '{invalid');
    await settled('error');
    await writeFile(resolve(directory, 'stylelint.config.json'), configuration());
    await settled('ready');

    const beforeReload = await tracked();
    await writeFile(entry, runtime(2));
    await settled('ready', 2, beforeReload.length + 2);
    expect((await tracked()).slice(beforeReload.length).sort()).toEqual(['src/other.css', 'src/probe.css']);
  } finally {
    if (child.pid) process.kill(-child.pid, 'SIGTERM');
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);