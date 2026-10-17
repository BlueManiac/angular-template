#!/usr/bin/env bun
import assert from 'node:assert/strict';
import console from 'node:console';
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { appendFile, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { parseArgs } from 'node:util';

const { AbortController, AbortSignal, Bun, Response, fetch } = globalThis;
const { values, positionals: argumentsList } = parseArgs({
  options: { root: { type: 'string' }, help: { type: 'boolean' } },
  allowPositionals: true,
});
if (values.root !== undefined) process.chdir(values.root);
const output = resolve('.agent/watcher-stress');
const lockFile = resolve(output, 'run.lock');
const home = 'src/features/home/home.page.ts';
const spec = 'src/features/home/home.page.spec.ts';
const usersSpec = 'src/features/users/users.page.spec.ts';
const config = 'tsconfig.json';
const addedFeature = 'src/features/watchtower-stress-added';
const addedComponent = `${addedFeature}/added.page.ts`;
const addedSpec = `${addedFeature}/added.page.spec.ts`;
const unrequestedComponent = `${addedFeature}/unrequested.page.ts`;
let addedFeatureCreated = false;
const services = ['vite-server', 'typecheck', 'vitest', 'eslint', 'stylelint'];
const originals = new Map();
const states = new Map();
const subscribers = new Set();
const observations = [];
const results = [];
const statusChecks = [];
const watchers = [];
const originalPids = {};
const interruption = new AbortController();
let currentStage = 'baseline';
let displaced = false;
let restoring = false;
let mutated = false;
let interrupted;
let baseUrl;
let homeOriginal;
let specOriginal;

function ensureRunning() {
  if (interrupted && !restoring) throw new Error(`Interrupted by ${interrupted}`);
}

function interrupt(signal) {
  if (interrupted) return;
  interrupted = signal;
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  interruption.abort();
  console.error(`${signal}: stopping stress tests and restoring inputs...`);
  for (const callback of subscribers) callback();
}

async function inspectStatus() {
  const child = Bun.spawn(['bun', 'run', 'watchtower', '--json'], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

async function observe(service) {
  try {
    const state = JSON.parse(await readFile(resolve('.watchtower', service, 'service.json'), 'utf8'));
    const previous = states.get(service);
    states.set(service, state);
    if (!previous || previous.status !== state.status || JSON.stringify(previous.diagnostics) !== JSON.stringify(state.diagnostics)) {
      const event = { at: new Date().toISOString(), stage: currentStage, service, status: state.status, pid: state.server.pid, diagnostics: state.diagnostics };
      observations.push(event);
      console.log(JSON.stringify(event));
    }
    for (const callback of subscribers) callback();
  } catch (error) {
    console.log(JSON.stringify({ stage: currentStage, service, stateReadError: error.message }));
  }
}

function waitFor(description, predicate, timeout = 25000) {
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      subscribers.delete(check);
      reject(new Error(`Timed out: ${description}; ${JSON.stringify(Object.fromEntries([...states].map(([name, state]) => [name, state.status])))}`));
    }, timeout);
    function check() {
      if (interrupted && !restoring) {
        clearTimeout(timer);
        subscribers.delete(check);
        reject(new Error(`Interrupted by ${interrupted}`));
      } else if (predicate()) {
        clearTimeout(timer);
        subscribers.delete(check);
        resolvePromise();
      }
    }
    subscribers.add(check);
    check();
  });
}

async function requestHome(expectedInitializer) {
  ensureRunning();
  const timeout = AbortSignal.timeout(20000);
  const signal = restoring ? timeout : AbortSignal.any([timeout, interruption.signal]);
  const response = await fetch(`${baseUrl}/${home}?stress=${Date.now()}`, { signal });
  const text = await response.text();
  if (expectedInitializer !== undefined) {
    assert.equal(response.status, 200, 'expected initializer requires a successful module response');
    assert.ok(new RegExp(`\\bsignal\\(\\s*${expectedInitializer}\\s*[,)]`).test(text), `transformed module must contain latest signal(${expectedInitializer}) initializer`);
  }
  const result = { httpStatus: response.status, contentType: response.headers.get('content-type'), moduleBody: text.includes('count = signal('), errorExcerpt: response.ok ? undefined : text.slice(0, 350) };
  console.log(JSON.stringify({ stage: currentStage, request: result }));
  return result;
}

async function change(file, content) {
  ensureRunning();
  await writeFile(file, content);
  const { stdout, stderr, exitCode } = await inspectStatus();
  statusChecks.push({ stage: currentStage, exitCode, states: stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) });
  console.log(JSON.stringify({ stage: currentStage, immediateStatusCheck: { exitCode, stdout: stdout.trim(), stderr: stderr.trim() } }));
  ensureRunning();
  if (['type-error', 'template-error', 'syntax-error', 'test-failure', 'test-collection-error', 'persistent-test-failure', 'persistent-template-error', 'config-error', 'missing-resource'].includes(currentStage)) {
    assert.equal(exitCode, 1, 'the first status check must detect the injected failure, not return stale ready');
  }
}

async function restore() {
  restoring = true;
  try {
    if (addedFeatureCreated) {
      await rm(resolve(addedFeature), { recursive: true });
      addedFeatureCreated = false;
    }
    for (const [file, content] of originals) {
      const current = await readFile(file).catch(() => undefined);
      if (!current || !current.equals(content)) await writeFile(file, content);
    }
    if (displaced) {
      await rm(resolve(output, 'home.page.displaced.ts'), { force: true });
      displaced = false;
    }
    const response = await requestHome(0);
    assert.equal(response.httpStatus, 200, 'restored home module must compile');
    const { stdout, exitCode } = await inspectStatus();
    assert.equal(exitCode, 0, `restored inputs must validate: ${stdout}`);
    await waitFor('all services recover', () => services.every(service => states.get(service)?.status === 'ready'), 35000);
  } finally {
    restoring = false;
  }
}

const stages = {
  'unrequested-template-error': async () => {
    await mkdir(resolve(addedFeature));
    addedFeatureCreated = true;
    const invalidComponent = `import { Component } from '@angular/core';
@Component({ selector: 'app-stress-added', template: '<p>{{ format([20][1]) }}</p>' })
export class AddedPage {
  format(value: number): number { return value; }
}
`;
    await change(unrequestedComponent, invalidComponent);
    assert.equal(statusChecks.at(-1).exitCode, 1, 'unrequested template errors must fail the first status check');
    await waitFor('unrequested template diagnostic', () => states.get('vite-server')?.status === 'degraded');
    assert.ok(states.get('vite-server').diagnostics.some(diagnostic => diagnostic.file === unrequestedComponent && diagnostic.message.includes('number | undefined')));
    await change(home, homeOriginal.replace('signal(0)', 'signal(0 + 0)'));
    assert.equal(statusChecks.at(-1).exitCode, 1, 'an unrelated successful compilation must retain the template error');
    const cached = await inspectStatus();
    assert.equal(cached.exitCode, 1, 'repeated status checks must retain the cached template error');
    await writeFile(resolve(unrequestedComponent), invalidComponent.replace('format([20][1])', 'format(20)'));
    const fixed = await inspectStatus();
    assert.equal(fixed.exitCode, 0, `corrected unrequested template must recover: ${fixed.stdout}`);
    await waitFor('corrected unrequested template recovers', () => services.every(service => states.get(service)?.status === 'ready'));
  },
  'add-angular-feature': async () => {
    await mkdir(resolve(addedFeature));
    addedFeatureCreated = true;
    await writeFile(resolve(addedComponent), `import { Component, signal } from '@angular/core';
@Component({ selector: 'app-stress-added', template: '<p>{{ message() }}</p>' })
export class AddedPage { readonly message = signal('New component'); }
`);
    await writeFile(resolve(addedSpec), `import { TestBed } from '@angular/core/testing';
import { expect, it } from 'vitest';
import { AddedPage } from './added.page';
it('compiles a newly discovered Angular component', () => {
  const fixture = TestBed.createComponent(AddedPage);
  fixture.detectChanges();
  expect((fixture.nativeElement as HTMLElement).textContent).toContain('New component');
});
`);
    const status = await inspectStatus();
    assert.equal(status.exitCode, 0, `new Angular component and spec must validate without restarting: ${status.stdout}`);
    const records = status.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(records.find(record => record.service === 'vitest').pid, originalPids.vitest, 'adding Angular files must preserve the Vitest PID');
    const response = await fetch(`${baseUrl}/${addedComponent}?stress=${Date.now()}`, { signal: AbortSignal.timeout(20000) });
    const text = await response.text();
    assert.equal(response.status, 200, 'new Angular component must compile in Vite');
    assert.ok(response.headers.get('content-type')?.includes('javascript'), 'new module must be JavaScript, not HTML fallback');
    assert.ok(text.includes('New component') && !/@Component\s*\(/.test(text), `new module must contain transformed Angular output: ${text.slice(0, 1200)}`);
    assert.equal(records.find(record => record.service === 'vite-server').pid, originalPids['vite-server'], 'adding Angular files must preserve the Vite PID');
  },
  'type-error': async () => {
    await change(home, homeOriginal.replace('signal(0)', 'signal<string>(0)'));
    await waitFor('typecheck detects type error', () => states.get('typecheck')?.status === 'degraded');
    assert.equal((await requestHome()).httpStatus, 500);
    await waitFor('dev server records type error', () => states.get('vite-server')?.status === 'degraded');
  },
  'template-error': async () => {
    await change(home, homeOriginal.replace('{{ count() }}', '{{ watcherStressMissingMember() }}'));
    assert.equal((await requestHome()).httpStatus, 500);
    await waitFor('dev server records template error', () => states.get('vite-server')?.status === 'degraded');
  },
  'syntax-error': async () => {
    await change(home, homeOriginal + '\nexport const watcherStressInvalid = ;\n');
    await waitFor('typecheck and ESLint detect syntax error', () => ['typecheck', 'eslint'].every(service => ['degraded', 'error'].includes(states.get(service)?.status)));
    assert.equal((await requestHome()).httpStatus, 500);
    await waitFor('test watcher reports broken dependency', () => states.get('vitest')?.status === 'degraded');
  },
  'test-failure': async () => {
    await change(spec, specOriginal.replace("'1 local edits'", "'999 local edits'"));
    await waitFor('test watcher records assertion failure', () => states.get('vitest')?.status === 'degraded');
    assert.ok(states.get('vitest').diagnostics.some(diagnostic => diagnostic.kind === 'test-failure'));
  },
  'test-collection-error': async () => {
    await change(spec, "import './watcher-stress-missing';\n" + specOriginal);
    await waitFor('test watcher records collection failure', () => states.get('vitest')?.status === 'degraded');
    assert.ok(states.get('vitest').diagnostics.some(diagnostic => ['collection-error', 'unhandled-error'].includes(diagnostic.kind)));
  },
  'persistent-test-failure': async () => {
    await change(spec, specOriginal.replace("'1 local edits'", "'999 local edits'"));
    await waitFor('home assertion fails', () => states.get('vitest')?.status === 'degraded');
    const start = observations.length;
    await change(usersSpec, originals.get(usersSpec).toString() + '\n');
    await waitFor('unrelated test rerun finishes', () => observations.slice(start).some(event => event.service === 'vitest' && event.status === 'pending') && states.get('vitest')?.status !== 'pending');
    assert.equal(states.get('vitest').status, 'degraded', 'passing unrelated tests must not erase a still-failing home assertion');
    assert.ok(states.get('vitest').diagnostics.some(diagnostic => diagnostic.file === spec));
  },
  'persistent-template-error': async () => {
    await change(home, homeOriginal.replace('{{ count() }}', '{{ watcherStressMissingMember() }}'));
    await waitFor('home template fails', () => states.get('vitest')?.status === 'degraded');
    await change(usersSpec, originals.get(usersSpec).toString() + '\n');
    await waitFor('unrelated validation finishes', () => states.get('vitest')?.status !== 'pending');
    assert.equal(states.get('vitest').status, 'degraded', 'unrelated validation must not erase a still-invalid home template');
  },
  'config-error': async () => {
    await change(config, '{ "compilerOptions": ');
    await waitFor('typecheck detects invalid configuration', () => ['degraded', 'error'].includes(states.get('typecheck')?.status));
    assert.ok(states.get('typecheck').diagnostics.length > 0);
  },
  'missing-resource': async () => {
    const start = homeOriginal.indexOf('  template: `');
    const end = homeOriginal.indexOf('`,', start) + 2;
    assert.ok(start >= 0 && end > start);
    await change(home, homeOriginal.slice(0, start) + "  templateUrl: './watcher-stress-missing.html'," + homeOriginal.slice(end));
    assert.equal((await requestHome()).httpStatus, 500);
    await waitFor('dev server reports missing external template', () => states.get('vite-server')?.status === 'degraded');
  },
  'unlink-readd': async () => {
    await rename(home, resolve(output, 'home.page.displaced.ts'));
    displaced = true;
    await waitFor('typecheck detects removed feature', () => states.get('typecheck')?.status === 'degraded');
    const response = await requestHome();
    assert.ok(response.httpStatus >= 400 || !response.moduleBody, 'removed module must not serve stale successful output');
  },
  'edit-storm': async () => {
    const requests = Array.from({ length: 16 }, (_, index) => fetch(`${baseUrl}/${home}?burst=${index}`, { signal: AbortSignal.timeout(20000) }).then(async response => ({ status: response.status, bytes: (await response.text()).length })).catch(error => ({ error: error.message })));
    for (let index = 0; index < 80; index++) {
      ensureRunning();
      await writeFile(home, homeOriginal.replace('signal(0)', `signal(${index % 2})`));
      if (index % 8 === 0) {
        await rename(home, resolve(output, 'home.page.displaced.ts'));
        displaced = true;
        await rename(resolve(output, 'home.page.displaced.ts'), home);
        displaced = false;
      }
    }
    ensureRunning();
    await writeFile(home, homeOriginal);
    console.log(JSON.stringify({ stage: currentStage, burstResponses: await Promise.all(requests) }));
  },
  'convergence-storm': async () => {
    const requests = [];
    for (let index = 0; index < 80; index++) {
      ensureRunning();
      await writeFile(home, homeOriginal.replace('signal(0)', `signal(${index + 10})`));
      if (index % 4 === 0) requests.push(fetch(`${baseUrl}/${home}?convergence=${index}`, { signal: AbortSignal.timeout(20000) }).then(async response => ({ status: response.status, bytes: (await response.text()).length })).catch(error => ({ error: error.message })));
    }
    await change(home, homeOriginal.replace('signal(0)', 'signal(53)'));
    console.log(JSON.stringify({ stage: currentStage, concurrentResponses: await Promise.all(requests) }));
    await requestHome(53);
  },
};

if (values.help) {
  console.log('Usage: watchtower-stresstest [--root <project-directory>] [case ...]\nRuns all cases by default against the current directory or --root. Requires five healthy services. Temporarily edits source and configuration; do not edit those files during a run.\nCases:\n' + Object.keys(stages).join('\n'));
} else {
  const selected = argumentsList.length ? argumentsList : Object.keys(stages);
  for (const name of selected) assert.ok(Object.hasOwn(stages, name), `Unknown stage: ${name}`);
  await mkdir(output, { recursive: true });
  const lock = await open(lockFile, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error(`Stress test lock exists: ${lockFile}. Another run may be active. If it was force-killed, restore files from the backups before removing the lock.`);
    throw error;
  });
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, files: [home, spec, usersSpec, config], createdFiles: [addedComponent, addedSpec, unrequestedComponent] }));
    const baseline = await inspectStatus();
    assert.equal(baseline.exitCode, 0, `All five services must be healthy before stress testing.\n${baseline.stdout}\n${baseline.stderr}`);
    ensureRunning();
    for (const file of [home, spec, usersSpec, config]) originals.set(file, await readFile(file));
    homeOriginal = originals.get(home).toString();
    specOriginal = originals.get(spec).toString();
    assert.ok(homeOriginal.includes('signal(0)') && homeOriginal.includes('{{ count() }}'), 'Home fixture changed: expected signal(0) and {{ count() }}');
    assert.ok(specOriginal.includes("'1 local edits'"), 'Home test fixture changed: expected 1 local edits assertion');
    for (const [file, content] of originals) await writeFile(resolve(output, file.split('/').at(-1) + '.backup'), content);
    for (const service of services) {
      watchers.push(watch(resolve('.watchtower', service), (_event, filename) => {
        if (String(filename) === 'service.json') void observe(service);
      }));
    }
    await Promise.all(services.map(observe));
    for (const [service, state] of states) originalPids[service] = state.server.pid;
    baseUrl = states.get('vite-server').server.url;
    assert.ok(baseUrl, 'Development server URL is missing');
    for (const name of selected) {
      ensureRunning();
      currentStage = name;
      const start = observations.length;
      let outcome = 'passed';
      let failure;
      try {
        mutated = true;
        await stages[name]();
      } catch (error) {
        outcome = 'failed';
        failure = error.message;
      } finally {
        currentStage = `${name}:restore`;
        try {
          await restore();
        } catch (error) {
          outcome = 'failed';
          failure = `${failure ?? ''} Recovery: ${error.message}`;
        }
      }
      const result = { stage: name, outcome, failure, observedTransitions: observations.length - start };
      results.push(result);
      console.log(JSON.stringify({ result }));
      if (outcome === 'failed') process.exitCode ||= 1;
      if (interrupted || services.some(service => states.get(service)?.status !== 'ready')) break;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode ||= 1;
  } finally {
    try {
      if (mutated) {
        currentStage = 'final-restore';
        await restore().catch(error => {
          process.exitCode ||= 1;
          console.error(`Final recovery failed: ${error.message}`);
        });
        const fileHashes = {};
        for (const [file, content] of originals) {
          const restored = await readFile(file);
          assert.ok(restored.equals(content), `Original content not restored: ${file}`);
          fileHashes[file] = createHash('sha256').update(restored).digest('hex');
        }
        const report = { at: new Date().toISOString(), results, statusChecks, originalPids, finalPids: Object.fromEntries([...states].map(([name, state]) => [name, state.server.pid])), fileHashes, observations };
        await appendFile(resolve(output, 'reports.jsonl'), JSON.stringify(report) + '\n');
        console.log(JSON.stringify({ summary: { results, originalPids, finalPids: report.finalPids, fileHashes } }));
      }
    } finally {
      for (const watcher of watchers) watcher.close();
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
      await lock.close();
      if (!mutated || await Promise.all([...originals].map(async ([file, content]) => (await readFile(file).catch(() => undefined))?.equals(content))).then(matches => matches.every(Boolean))) {
        await rm(lockFile);
      } else {
        console.error(`Inputs could not be restored. Backups and lock retained in ${output}`);
      }
    }
  }
}