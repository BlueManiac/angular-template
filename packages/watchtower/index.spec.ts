import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('loads every public export through Node without a TypeScript bundler', async () => {
  const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8')) as {
    name: string;
    exports: Record<string, string>;
  };
  const exports = Object.keys(manifest.exports).map(entry => entry === '.' ? manifest.name : `${manifest.name}${entry.slice(1)}`);
  await expect(promisify(execFile)('node', ['--input-type=module', '--eval',
    `await Promise.all(${JSON.stringify(exports)}.map(specifier => import(specifier)));`,
  ], { cwd: new URL('.', import.meta.url) })).resolves.toMatchObject({ stderr: '' });
});
