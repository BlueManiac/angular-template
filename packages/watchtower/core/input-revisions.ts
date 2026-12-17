import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, watch } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { replaceStateFile, serviceStateFile } from './service-storage.ts';

export type InputDefinition = {
  directories: readonly string[];
  files?: readonly string[];
  accepts?: (file: string) => boolean;
};

export function inputMatches(definition: InputDefinition, file: string): boolean {
  if (definition.files?.includes(file)) return true;
  return definition.directories.some(directory => file.startsWith(`${directory}/`)) && (definition.accepts?.(file) ?? true);
}

export function snapshotInputs(definition: InputDefinition, root = process.cwd()) {
  const files: string[] = [];
  function collect(directory: string): void {
    if (!existsSync(resolve(root, directory))) {
      return;
    }
    for (const entry of readdirSync(resolve(root, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        collect(file);
      } else if (entry.isFile() && (definition.accepts?.(file) ?? true)) {
        files.push(file);
      }
    }
  }
  for (const directory of definition.directories) collect(directory);
  files.push(...(definition.files ?? []));
  const hash = createHash('sha256');
  const inputs = new Map<string, string>();
  for (const file of [...new Set(files)].sort()) {
    try {
      const path = resolve(root, file);
      if (process.platform === 'win32') {
        // Windows file timestamps can settle after a write, and the readers may use different runtimes.
        inputs.set(file, createHash('sha256').update(readFileSync(path)).digest('hex'));
      } else {
        const stat = statSync(path, { bigint: true });
        inputs.set(file, `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`);
      }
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
  const file = resolve(dirname(serviceStateFile(serviceName)), 'check.json');
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ revision }));
  await replaceStateFile(temporary, file);
}

export async function watchServiceChecks(serviceName: string, check: () => void | Promise<void>): Promise<() => void> {
  const directory = dirname(serviceStateFile(serviceName));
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