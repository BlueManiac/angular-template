import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';

const cli = fileURLToPath(new URL('./stresstest.mjs', import.meta.url));

it('lists framework-independent cases from an unrelated working directory without creating a project', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watchtower-help-'));
  try {
    const result = spawnSync('bun', [cli, '--help'], { cwd: root, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('no application or running app services required');
    expect(result.stdout).toContain('unrequested-type-error');
    expect(result.stdout).toContain('convergence-storm');
    expect(result.stdout).not.toContain('add-angular-feature');
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true });
  }
});

it('rejects the old application-root option and unknown cases before starting services', () => {
  for (const args of [['--root', '/not-an-application'], ['not-a-case']]) {
    const result = spawnSync('bun', [cli, ...args], { encoding: 'utf8' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Unknown option|Unknown stage/);
  }
});

it.each([
  { status: 500, body: 'compile failed', contentType: 'text/javascript', error: 'successful module response' },
  { status: 200, body: 'export const count = 52;', contentType: 'text/javascript', error: 'Expected latest count = 53' },
  { status: 200, body: 'export const count = 53;', contentType: 'text/html', error: 'Expected a JavaScript module response' },
])('rejects invalid convergence responses: $status, $body, $contentType', async ({ status, body, contentType, error }) => {
  const text = await readFile(cli, 'utf8');
  const source = ts.createSourceFile('stress.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'requestModule');
  if (!declaration) throw new Error('Stress harness requestModule function is missing');
  const request = runInNewContext(`${declaration.getText(source)}; requestModule`, {
    AbortSignal,
    fetch: async () => new Response(body, { status, headers: { 'content-type': contentType } }),
    baseUrl: 'http://localhost',
    moduleFile: 'src/counter.ts',
    assert,
  }) as (file: string | undefined, initializer: number) => Promise<unknown>;
  await expect(request(undefined, 53)).rejects.toThrow(error);
});
import assert from 'node:assert/strict';
