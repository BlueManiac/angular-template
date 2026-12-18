import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { browserTestInputSnapshot, testInputSnapshot, viteInputSnapshot } from '../../watchtower.inputs';

let directory: string | undefined;

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

it('invalidates each service snapshot when shared input definitions change', async () => {
  await mkdir('.agent', { recursive: true });
  const root = await mkdtemp(resolve('.agent/watchtower-inputs-'));
  directory = root;
  const file = resolve(root, 'watchtower.inputs.ts');
  await writeFile(file, 'first');
  const snapshots = [viteInputSnapshot, testInputSnapshot, browserTestInputSnapshot];
  const before = snapshots.map(snapshot => snapshot(root).revision);
  await writeFile(file, 'changed');
  expect(snapshots.map(snapshot => snapshot(root).revision)).toEqual(
    before.map(revision => expect.not.stringMatching(`^${revision}$`)),
  );
});
