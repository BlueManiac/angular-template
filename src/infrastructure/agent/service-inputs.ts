import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync, watch } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const configurationFiles = ['package.json', 'eslint.config.mjs', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.spec.json', 'vite.config.ts', 'vitest.config.ts', 'vitest.browser.config.ts', 'drizzle.config.ts'];

export function serviceInputRevision(serviceName: string, root = process.cwd()): string {
  return serviceInputSnapshot(serviceName, root).revision;
}

export function serviceInputSnapshot(serviceName: string, root = process.cwd()) {
  const files: string[] = [];
  function collect(directory: string): void {
    if (!existsSync(resolve(root, directory))) {
      return;
    }
    for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        collect(file);
      } else if (entry.isFile()
        && (serviceName !== 'typecheck' || (file.endsWith('.ts') && !file.endsWith('.spec.ts')))
        && (serviceName !== 'eslint' || /\.(?:[cm]?[jt]sx?|html)$/.test(file))
        && (serviceName !== 'stylelint' || file.endsWith('.css'))) {
        files.push(file);
      }
    }
  }
  collect('src');
  if (serviceName === 'eslint') collect('scripts');
  const configs = serviceName === 'stylelint'
    ? ['package.json', 'stylelint.config.json', 'src/infrastructure/agent/stylelint/stylelint-watcher.ts', 'src/infrastructure/agent/service-inputs.ts', 'src/infrastructure/agent/service-state.ts']
    : serviceName === 'typecheck'
    ? ['tsconfig.json', 'vite.config.ts', 'vitest.config.ts', 'drizzle.config.ts']
    : serviceName === 'dev-server-state'
      ? ['package.json', 'tsconfig.json', 'tsconfig.app.json', 'vite.config.ts']
      : configurationFiles;
  files.push(...configs);
  const hash = createHash('sha256');
  const inputs = new Map<string, string>();
  for (const file of files.sort()) {
    try {
      const stat = statSync(resolve(root, file), { bigint: true });
      inputs.set(file, `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`);
    } catch (error: unknown) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
        throw error;
      }
      inputs.set(file, 'missing');
    }
    hash.update(`${file}:${inputs.get(file)}\n`);
  }
  return { revision: hash.digest('hex'), files: inputs };
}

export async function requestServiceCheck(serviceName: string, revision: string): Promise<void> {
  const file = resolve('.agent', serviceName, 'check.json');
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ revision }));
  await rename(temporary, file);
}

export async function watchServiceChecks(serviceName: string, check: () => void | Promise<void>): Promise<() => void> {
  const directory = resolve('.agent', serviceName);
  await mkdir(directory, { recursive: true });
  let revision: string | undefined;
  let checks = Promise.resolve();
  let closed = false;
  const watcher = watch(directory, (_event, filename) => {
    if (String(filename) !== 'check.json') {
      return;
    }
    void readFile(resolve(directory, 'check.json'), 'utf8').then((text) => {
      const request: unknown = JSON.parse(text);
      if (request && typeof request === 'object' && 'revision' in request && typeof request.revision === 'string' && request.revision !== revision) {
        revision = request.revision;
        checks = checks.then(async () => {
          if (!closed) {
            await check();
          }
        }).catch((error: unknown) => console.error(`${serviceName} check request failed:`, error));
      }
    }).catch((error: unknown) => console.error(`${serviceName} check request failed:`, error));
  });
  return () => {
    closed = true;
    watcher.close();
  };
}