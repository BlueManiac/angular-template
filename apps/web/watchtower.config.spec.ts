import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { inputMatches, snapshotInputs } from '@angular-template/watchtower';
import { viteInputs } from './vite.config';
import { vitestInputs, vitestTsconfigs } from './vitest.config';
import config from './watchtower.config';

it('isolates application revisions from unrelated tooling and test inputs', async () => {
  const stylelint = config.plugins.find(plugin => plugin.name === 'stylelint');
  expect(stylelint).toBeDefined();
  expect(config.plugins.find(plugin => plugin.name === 'typecheck')?.accepts?.('vitest.browser.config.ts')).toBe(true);
  expect(vitestTsconfigs).toContain('tsconfig.watchtower.json');
  expect(vitestTsconfigs).not.toContain('../../packages/watchtower/tsconfig.json');
  for (const file of ['src/main.ts', 'src/styles.css', 'public/icon.svg', 'index.html']) {
    expect(inputMatches(viteInputs, file), file).toBe(true);
  }
  for (const file of ['src/home.spec.ts', 'packages/watchtower/plugins-vite/client/vite-client-plugin.spec.ts', 'packages/watchtower/plugins/eslint.ts', 'packages/watchtower/core/runner.ts', 'watchtower.config.ts', '.watchtower/vite-server/service.json']) {
    expect(inputMatches(viteInputs, file), file).toBe(false);
  }
  expect(inputMatches(vitestInputs, '../../packages/watchtower/core/runner.spec.ts')).toBe(false);
  expect(inputMatches(vitestInputs, 'stylelint.config.json')).toBe(true);
  expect(inputMatches(vitestInputs, 'src/home.browser.spec.ts')).toBe(false);
  expect(inputMatches(vitestInputs, 'packages/watchtower/README.md')).toBe(false);

  await mkdir('.agent', { recursive: true });
  const directory = await mkdtemp(resolve('.agent/input-boundary-spec-'));
  try {
    await mkdir(resolve(directory, 'packages/watchtower/plugins'), { recursive: true });
    await mkdir(resolve(directory, 'src'));
    const viteRevision = snapshotInputs(viteInputs, directory).revision;
    const styleRevision = stylelint?.snapshot(directory).revision;
    await writeFile(resolve(directory, 'packages/watchtower/plugins/eslint.ts'), 'export const probe = 1;');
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

it('rejects relative and package imports between application source and Watchtower', async () => {
  const { stdout } = await promisify(execFile)('bun', ['--eval', `
import { ESLint } from 'eslint';
const eslint = new ESLint();
const cases = [
  ['src/boundary-probe.ts', "import '../../../packages/watchtower';"],
  ['src/boundary-probe.ts', "import '@angular-template/watchtower';"],
  ['src/boundary-probe.ts', "import '@angular-template/watchtower/vite/client';"],
  ['src/boundary-probe.ts', "import './shared/button.component';"],
];
const results = await Promise.all(cases.map(async ([filePath, code]) =>
  (await eslint.lintText(code, { filePath })).flatMap(result => result.messages.map(message => message.ruleId))));
console.log(JSON.stringify(results));
`]);
  const results = JSON.parse(stdout) as string[][];
  for (const result of results.slice(0, 3)) expect(result).toContain('no-restricted-imports');
  expect(results[3]).not.toContain('no-restricted-imports');
  const { stdout: packageResults } = await promisify(execFile)('bun', ['--eval', `
import { ESLint } from 'eslint';
const eslint = new ESLint();
const results = await eslint.lintText("import '../../apps/web/src/main';", { filePath: 'boundary-probe.ts' });
console.log(JSON.stringify(results.flatMap(result => result.messages.map(message => message.ruleId))));
`], { cwd: new URL('../../packages/watchtower/', import.meta.url) });
  expect(JSON.parse(packageResults)).toContain('no-restricted-imports');
});

it('requires component color tokens while allowing literal theme definitions', async () => {
  const lint = async (code: string, file: string) => {
    const { stdout } = await promisify(execFile)('bun', ['--eval', `
      import stylelint from 'stylelint';
      const result = await stylelint.lint({ code: process.argv[1], codeFilename: process.argv[2], configFile: 'stylelint.config.json' });
      console.log(JSON.stringify({ errored: result.errored, results: result.results.map(entry => ({ warnings: entry.warnings })) }));
    `, code, resolve(file)]);
    return JSON.parse(stdout) as { errored: boolean; results: { warnings: { rule: string }[] }[] };
  };
  const raw = await lint('.panel { color: #fff; }', 'src/shared/probe.css');
  expect(raw.results[0]?.warnings.some(warning => warning.rule === 'scale-unlimited/declaration-strict-value')).toBe(true);
  const tokens = await lint('.panel {\n  color: var(--color-ink);\n  padding: var(--size-3);\n}\n', 'src/shared/probe.css');
  expect(tokens.errored).toBe(false);
  const theme = await lint(':root { --color-ink: #fff; }', 'src/styles.css');
  expect(theme.errored).toBe(false);
});

it('consumes every public workspace export through Node without a TypeScript bundler', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../packages/watchtower/package.json', import.meta.url), 'utf8')) as {
    name: string;
    exports: Record<string, string>;
  };
  const exports = Object.keys(manifest.exports).map(entry => entry === '.' ? manifest.name : `${manifest.name}${entry.slice(1)}`);
  await expect(promisify(execFile)('node', ['--input-type=module', '--eval',
    `await Promise.all(${JSON.stringify(exports)}.map(specifier => import(specifier)));`,
  ])).resolves.toMatchObject({ stderr: '' });
});
