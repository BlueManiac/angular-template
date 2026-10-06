import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import { expect, it } from 'vitest';

it('reloads ESLint rules after a configuration change in the same watcher', async () => {
  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/lint-spec-'));
  const stateDirectory = resolve(directory, '.agent/lint');
  await mkdir(stateDirectory, { recursive: true });
  await mkdir(resolve(directory, 'src'));
  const configuration = (severity: string) => `export default ${JSON.stringify([{ ignores: ['.agent/**'] }, { files: ['**/*.js'], rules: { 'no-debugger': severity } }])};`;
  await writeFile(resolve(directory, 'eslint.config.mjs'), configuration('off'));
  await writeFile(resolve(directory, 'src/probe.js'), 'debugger;\n');
  const child = spawn('bun', [resolve('src/infrastructure/agent/lint/lint-watcher.ts')], { cwd: directory, stdio: 'ignore' });
  const exited = new Promise<number | null>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', resolveExit);
  });
  function settled(status: string): Promise<{ status: string; diagnostics: string[] }> {
    return new Promise((resolveState, reject) => {
      const timer = setTimeout(() => {
        observer.close();
        reject(new Error(`Lint fixture did not reach ${status}`));
      }, 4000);
      const check = () => {
        void readFile(resolve(stateDirectory, 'service.json'), 'utf8').then(text => {
          const state = JSON.parse(text) as { status: string; diagnostics: string[] };
          if (state.status === status) {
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
    await settled('ready');
    const failed = settled('degraded');
    await writeFile(resolve(directory, 'eslint.config.mjs'), configuration('error'));
    const state = await failed;
    expect(state.diagnostics.some(message => message.includes('no-debugger'))).toBe(true);
    const recovered = settled('ready');
    await writeFile(resolve(directory, 'eslint.config.mjs'), configuration('off'));
    await recovered;
  } finally {
    child.kill('SIGTERM');
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);