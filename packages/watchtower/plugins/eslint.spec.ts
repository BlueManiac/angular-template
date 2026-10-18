import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { expect, it } from 'vitest';
import { snapshotInputs } from '../core/input-revisions';
const eslintInputs = { directories: ['src'], files: ['eslint.config.mjs'], accepts: (file: string) => file.endsWith('.js') };

it('lints incrementally, preserves unrelated errors, and reloads shared configuration', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/eslint-spec-'));
  const stateDirectory = resolve(directory, '.watchtower/eslint');
  await mkdir(stateDirectory, { recursive: true });
  await mkdir(resolve(directory, 'src'));
  const configuration = (severity: string) => `import { appendFileSync } from 'node:fs';
appendFileSync('config-loads.log', 'load\\n');
export default [
  { ignores: ['.watchtower/**'] },
  {
    files: ['**/*.js'],
    plugins: { probe: { rules: { record: { create(context) {
      appendFileSync('linted-files.log', context.filename + '\\n');
      return {};
    } } } } },
    rules: { 'probe/record': 'error', 'no-debugger': '${severity}' },
  },
];`;
  await writeFile(resolve(directory, 'eslint.config.mjs'), configuration('off'));
  await writeFile(resolve(directory, 'src/probe.js'), 'debugger;\n');
  await writeFile(resolve(directory, 'src/other.js'), 'export default 1;\n');
  await writeFile(resolve(directory, 'src/styles.css'), ':root { color: red; }\n');
  const runner = new URL('../index.ts', import.meta.url).href;
  const plugin = new URL('./eslint.ts', import.meta.url).href;
  const child = spawn('bun', ['--eval', `import { runWatchtower } from '${runner}'; import { eslintPlugin } from '${plugin}'; await runWatchtower({ plugins: [eslintPlugin({ inputs: { directories: ['src'], files: ['eslint.config.mjs'], accepts: file => file.endsWith('.js') } })] });`], { cwd: directory, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const exited = new Promise<number | null>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', resolveExit);
  });
  function settled(status: string, revision = snapshotInputs(eslintInputs, directory).revision): Promise<{ status: string; diagnostics: string[]; summary?: string }> {
    const timeoutError = new Error(`ESLint fixture did not reach ${status}`);
    return new Promise((resolveState, reject) => {
      const timer = setTimeout(() => {
        observer.close();
        timeoutError.message += `\n${output}`;
        reject(timeoutError);
      }, 4000);
      const check = () => {
        void readFile(resolve(stateDirectory, 'service.json'), 'utf8').then(text => {
          const state = JSON.parse(text) as { status: string; diagnostics: string[]; validatedRevision?: string };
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
  async function tracked() {
    return {
      configurations: (await readFile(resolve(directory, 'config-loads.log'), 'utf8')).trim().split('\n').length,
      files: (await readFile(resolve(directory, 'linted-files.log'), 'utf8')).trim().split('\n').map(file => relative(directory, file)),
    };
  }
  try {
    expect((await settled('ready')).summary).toBe('3 files');
    const initial = await tracked();
    expect(initial.files.sort()).toEqual(['src/other.js', 'src/probe.js']);
    await writeFile(resolve(directory, 'src/probe.js'), 'debugger; // local edit\n');
    expect((await settled('ready')).summary).toBe('3 files');
    const local = await tracked();
    expect(local.configurations).toBe(initial.configurations);
    expect(local.files.slice(initial.files.length)).toEqual(['src/probe.js']);

    await writeFile(resolve(directory, 'eslint.config.mjs'), configuration('error'));
    const state = await settled('degraded');
    expect(state.diagnostics.some(message => message.includes('no-debugger'))).toBe(true);
    const configurationEdit = await tracked();
    expect(configurationEdit.configurations).toBeGreaterThan(local.configurations);
    expect(configurationEdit.files.slice(local.files.length).sort()).toEqual(['src/other.js', 'src/probe.js']);

    await writeFile(resolve(directory, 'src/other.js'), 'export default 2;\n');
    const unrelated = await settled('degraded');
    expect(unrelated.diagnostics.some(message => message.includes('src/probe.js'))).toBe(true);
    const partial = await tracked();
    expect(partial.configurations).toBe(configurationEdit.configurations);
    expect(partial.files.slice(configurationEdit.files.length)).toEqual(['src/other.js']);

    await rm(resolve(directory, 'src/probe.js'));
    expect((await settled('ready')).summary).toBe('2 files');
    const removed = await tracked();
    expect(removed).toEqual(partial);
    await writeFile(resolve(directory, 'src/probe.js'), 'debugger;\n');
    await settled('degraded');
    const added = await tracked();
    expect(added.configurations).toBe(partial.configurations);
    expect(added.files.slice(partial.files.length)).toEqual(['src/probe.js']);

    await writeFile(resolve(directory, 'src/probe.js'), 'export default 0;\n');
    await settled('ready');
    const fixed = await tracked();
    const eslintRevision = snapshotInputs(eslintInputs, directory).revision;
    await writeFile(resolve(directory, 'src/styles.css'), ':root { color: green; }\n');
    expect(snapshotInputs(eslintInputs, directory).revision).toBe(eslintRevision);
    await settled('ready');
    const styles = await tracked();
    expect(styles).toEqual(fixed);

    await writeFile(resolve(directory, 'eslint.config.mjs'), configuration('off'));
    await settled('ready');
    await writeFile(resolve(directory, 'src/probe.js'), 'debugger;\n');
    await settled('ready');
    await writeFile(resolve(directory, 'eslint.config.mjs'), configuration('warn'));
    expect((await settled('ready')).summary).toBe('3 files, 1 warning');
  } finally {
    child.kill('SIGTERM');
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);