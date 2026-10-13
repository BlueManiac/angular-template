import { execFile, spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { snapshotInputs } from '../core/input-revisions';
const stylelintInputs = { directories: ['src'], files: ['stylelint.config.json'], accepts: (file: string) => file.endsWith('.css') };

it('requires component color tokens while allowing literal theme definitions', async () => {
  const execute = promisify(execFile);
  const lint = async (code: string, file: string) => {
    const { stdout } = await execute('bun', ['--eval', `
      import stylelint from 'stylelint';
      const result = await stylelint.lint({ code: process.argv[1], codeFilename: process.argv[2], configFile: 'stylelint.config.json' });
      console.log(JSON.stringify({ errored: result.errored, results: result.results.map(entry => ({ warnings: entry.warnings })) }));
    `, code, resolve(file)]);
    return JSON.parse(stdout) as { errored: boolean; results: { warnings: { rule: string }[] }[] };
  };
  const raw = await lint('.panel { color: #fff; }', 'src/shared/probe.css');
  expect(raw.results[0].warnings.some(warning => warning.rule === 'scale-unlimited/declaration-strict-value')).toBe(true);
  const tokens = await lint('.panel {\n  color: var(--color-ink);\n  padding: var(--size-3);\n}\n', 'src/shared/probe.css');
  expect(tokens.errored).toBe(false);
  const theme = await lint(':root { --color-ink: #fff; }', 'src/styles.css');
  expect(theme.errored).toBe(false);
});

it('isolates CSS checks, retains unrelated errors, reloads config and runtime code', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/stylelint-spec-'));
  const stateDirectory = resolve(directory, '.watchtower/stylelint');
  await mkdir(stateDirectory, { recursive: true });
  await mkdir(resolve(directory, 'src'));
  const plugin = resolve(directory, 'record.mjs');
  await writeFile(plugin, `
import { appendFileSync } from 'node:fs';
import stylelint from '${pathToFileURL(resolve('node_modules/stylelint/lib/index.mjs')).href}';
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
  const runner = pathToFileURL(resolve('watchtower/index.ts')).href;
  const checker = pathToFileURL(resolve('watchtower/plugins/stylelint.ts')).href;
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
  function settled(status: string, runtimeVersion = 1, minimumChecks = 0): Promise<{ diagnostics: string[] }> {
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
    await settled('ready');
    const initial = await tracked();
    expect(initial.sort()).toEqual(['src/other.css', 'src/probe.css']);
    const revision = snapshotInputs(stylelintInputs, directory).revision;
    await writeFile(resolve(directory, 'src/probe.ts'), 'export const probe = 1;\n');
    expect(snapshotInputs(stylelintInputs, directory).revision).toBe(revision);

    await writeFile(resolve(directory, 'src/probe.css'), '.probe { color: #invalid; }\n');
    expect((await settled('degraded')).diagnostics.some(message => message.includes('color-no-invalid-hex'))).toBe(true);
    const local = await tracked();
    expect(local.slice(initial.length)).toEqual(['src/probe.css']);
    await writeFile(resolve(directory, 'src/other.css'), '.other { color: green; }\n');
    expect((await settled('degraded')).diagnostics.some(message => message.includes('src/probe.css'))).toBe(true);
    const unrelated = await tracked();
    expect(unrelated.slice(local.length)).toEqual(['src/other.css']);
    await rm(resolve(directory, 'src/probe.css'));
    await settled('ready');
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