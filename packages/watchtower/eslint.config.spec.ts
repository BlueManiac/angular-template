import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('rejects imports of consumer application source while allowing package-local code', async () => {
  const { stdout } = await promisify(execFile)('bun', ['--eval', `
import { ESLint } from 'eslint';
const eslint = new ESLint();
const cases = ["import '../../apps/consumer/src/main';", "import './core/input-revisions';"];
const results = await Promise.all(cases.map(async code =>
  (await eslint.lintText(code, { filePath: 'boundary-probe.ts' }))
    .flatMap(result => result.messages.map(message => message.ruleId))));
console.log(JSON.stringify(results));
`], { cwd: new URL('.', import.meta.url) });
  const results = JSON.parse(stdout) as string[][];
  expect(results[0]).toContain('no-restricted-imports');
  expect(results[1]).not.toContain('no-restricted-imports');
}, 15000);
