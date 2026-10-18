#!/usr/bin/env bun
import assert from 'node:assert/strict';
import console from 'node:console';
import { watch } from 'node:fs';
import { appendFile, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import { parseArgs } from 'node:util';
import { createStressProject } from './stress-project.mjs';

const { Bun, Response, fetch, AbortSignal } = globalThis;
const { values, positionals } = parseArgs({ options: { help: { type: 'boolean' } }, allowPositionals: true });
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(packageRoot, '.agent/watcher-stress');
const lockFile = resolve(output, 'run.lock');
const moduleFile = 'src/counter.ts';
const spec = 'src/counter.spec.ts';
const unrelatedSpec = 'src/unrelated.spec.ts';
const config = 'tsconfig.json';
const addedDirectory = 'src/added';
const services = ['vite', 'typecheck', 'vitest', 'eslint', 'stylelint'];
const originals = new Map();
const states = new Map();
const subscribers = new Set();
const observations = [];
const results = [];
const watchers = [];
let project;
let baseUrl;
let originalPids;
let interrupted;
let currentStage = 'baseline';
let moduleOriginal;
let specOriginal;
let observing = true;

function ensureRunning() {
  if (interrupted) throw new Error(`Interrupted by ${interrupted}`);
}

function interrupt(signal) {
  interrupted ??= signal;
  process.exitCode = signal === 'SIGINT' ? 130 : 143;
  console.error(`${signal}: stopping stress tests and their isolated services...`);
  for (const callback of subscribers) callback();
}

async function command(action, json = false) {
  const child = Bun.spawn([process.execPath, resolve(packageRoot, 'cli.ts'), action, ...(json ? ['--json'] : [])], {
    cwd: project, stdout: 'pipe', stderr: 'pipe', timeout: 60000,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

async function inspectStatus(expected) {
  const result = await command('check', true);
  if (expected !== undefined) assert.equal(result.exitCode, expected, `${currentStage}: ${result.stdout}\n${result.stderr}`);
  return result;
}

async function observe(service) {
  try {
    const state = JSON.parse(await readFile(resolve(project, '.watchtower', service, 'service.json'), 'utf8'));
    if (!observing) return;
    const previous = states.get(service);
    states.set(service, state);
    if (previous?.status !== state.status || JSON.stringify(previous?.diagnostics) !== JSON.stringify(state.diagnostics)) {
      observations.push({ stage: currentStage, service, status: state.status, pid: state.server.pid, diagnostics: state.diagnostics });
    }
    for (const callback of subscribers) callback();
  } catch (error) {
    console.error(`Cannot observe ${service}: ${error.message}`);
  }
}

function waitFor(description, predicate) {
  return new Promise((resolveWait, reject) => {
    const timer = setTimeout(() => {
      subscribers.delete(check);
      reject(new Error(`Timed out: ${description}; ${JSON.stringify(Object.fromEntries([...states].map(([name, state]) => [name, state.status])))}`));
    }, 30000);
    function check() {
      if (interrupted || predicate()) {
        clearTimeout(timer);
        subscribers.delete(check);
        if (interrupted) reject(new Error(`Interrupted by ${interrupted}`));
        else resolveWait();
      }
    }
    subscribers.add(check);
    check();
  });
}

async function change(file, content, expected = 1) {
  ensureRunning();
  await writeFile(resolve(project, file), content);
  await inspectStatus(expected);
  await Promise.all(services.map(observe));
  ensureRunning();
}

async function requestModule(file = moduleFile, initializer) {
  const response = await fetch(`${baseUrl}/${file}?stress=${Date.now()}`, { signal: AbortSignal.timeout(20000) });
  const text = await response.text();
  if (initializer !== undefined) {
    assert.equal(response.status, 200, 'Expected initializer requires a successful module response');
    assert.ok(new RegExp(`\\bcount\\s*=\\s*${initializer}\\b`).test(text), `Expected latest count = ${initializer}: ${text.slice(0, 500)}`);
    assert.ok(response.headers.get('content-type')?.includes('javascript'), 'Expected a JavaScript module response');
  }
  return { status: response.status, text };
}

async function restore() {
  await rm(resolve(project, addedDirectory), { recursive: true, force: true });
  for (const [file, content] of originals) await writeFile(resolve(project, file), content);
  await rm(resolve(project, 'counter.displaced.ts'), { force: true });
  await requestModule(moduleFile, 0);
  await inspectStatus(0);
  await Promise.all(services.map(observe));
  assert.ok(services.every(service => states.get(service)?.status === 'ready'), 'All isolated services must recover');
  assert.deepEqual(Object.fromEntries([...states].map(([name, state]) => [name, state.server.pid])), originalPids, 'Stress scenarios must not restart services');
}

const stages = {
  'unrequested-type-error': async () => {
    await mkdir(resolve(project, addedDirectory));
    const file = `${addedDirectory}/unrequested.ts`;
    await change(file, 'export const value: number = "invalid";\n');
    assert.ok(states.get('typecheck').diagnostics.some(diagnostic => diagnostic.includes('unrequested.ts')));
    await change(moduleFile, moduleOriginal + '\n');
    await inspectStatus(1);
    await change(file, 'export const value: number = 20;\n', 0);
  },
  'add-module': async () => {
    await mkdir(resolve(project, addedDirectory));
    await writeFile(resolve(project, addedDirectory, 'new.ts'), 'export const message = "New module";\n');
    await change(`${addedDirectory}/new.spec.ts`, 'import { expect, it } from "vitest";\nimport { message } from "./new";\nit("discovers a new module", () => { expect(message).toBe("New module"); });\n', 0);
    const response = await requestModule(`${addedDirectory}/new.ts`);
    assert.equal(response.status, 200);
    assert.ok(response.text.includes('New module'));
    assert.match(states.get('vitest').summary, /3 tests \(3 passed\), 3 files/);
  },
  'type-error': async () => {
    await change(moduleFile, moduleOriginal.replace('count: number = 0', 'count: string = 0'));
    assert.equal(states.get('typecheck').status, 'degraded');
  },
  'lint-error': async () => {
    await change(moduleFile, moduleOriginal + '\ndebugger;\n');
    assert.equal(states.get('eslint').status, 'degraded');
  },
  'style-error': async () => {
    await change('src/style.css', 'body { color: #ggg; }\n');
    assert.equal(states.get('stylelint').status, 'degraded');
  },
  'syntax-error': async () => {
    await change(moduleFile, moduleOriginal + '\nexport const invalid = ;\n');
    assert.ok(['degraded', 'error'].includes(states.get('typecheck').status));
    assert.equal(states.get('eslint').status, 'degraded');
    assert.equal(states.get('vitest').status, 'degraded');
    assert.equal((await requestModule()).status, 500);
    await waitFor('Vite records a transform error', () => states.get('vite')?.status === 'degraded');
  },
  'test-failure': async () => {
    await change(spec, specOriginal.replace('toBe(1)', 'toBe(999)'));
    assert.ok(states.get('vitest').diagnostics.some(diagnostic => diagnostic.kind === 'test-failure'));
  },
  'test-collection-error': async () => {
    await change(spec, 'import "./missing";\n' + specOriginal);
    assert.ok(states.get('vitest').diagnostics.some(diagnostic => ['collection-error', 'unhandled-error'].includes(diagnostic.kind)));
  },
  'persistent-test-failure': async () => {
    await change(spec, specOriginal.replace('toBe(1)', 'toBe(999)'));
    await change(unrelatedSpec, originals.get(unrelatedSpec).toString() + '\n');
    assert.equal(states.get('vitest').status, 'degraded', 'Passing unrelated tests must not erase a failing test');
    assert.ok(states.get('vitest').diagnostics.some(diagnostic => diagnostic.file === spec));
  },
  'config-error': async () => {
    await change(config, '{ "compilerOptions": ');
    assert.ok(['degraded', 'error'].includes(states.get('typecheck').status));
  },
  'missing-resource': async () => {
    await change(moduleFile, 'import "./missing.css";\n' + moduleOriginal);
    assert.equal((await requestModule()).status, 500);
    await waitFor('Vite records a missing import', () => states.get('vite')?.status === 'degraded');
  },
  'unlink-readd': async () => {
    await rename(resolve(project, moduleFile), resolve(project, 'counter.displaced.ts'));
    await inspectStatus(1);
    await Promise.all(services.map(observe));
    assert.equal(states.get('typecheck').status, 'degraded');
    const response = await requestModule();
    assert.ok(response.status >= 400 || !/\bcount\s*=/.test(response.text), 'Removed modules must not serve cached output');
  },
  'edit-storm': async () => {
    const requests = Array.from({ length: 16 }, () => requestModule());
    for (let index = 0; index < 80; index++) {
      ensureRunning();
      await writeFile(resolve(project, moduleFile), moduleOriginal.replace('count: number = 0', `count: number = ${index % 2}`));
      if (index % 8 === 0) {
        await rename(resolve(project, moduleFile), resolve(project, 'counter.displaced.ts'));
        await rename(resolve(project, 'counter.displaced.ts'), resolve(project, moduleFile));
      }
    }
    await Promise.all(requests);
  },
  'convergence-storm': async () => {
    const requests = [];
    for (let index = 0; index < 80; index++) {
      ensureRunning();
      await writeFile(resolve(project, moduleFile), moduleOriginal.replace('count: number = 0', `count: number = ${index + 10}`));
      if (index % 4 === 0) requests.push(requestModule());
    }
    await Promise.all(requests);
    await change(moduleFile, moduleOriginal.replace('count: number = 0', 'count: number = 53'), 0);
    await requestModule(moduleFile, 53);
  },
};

if (values.help) {
  console.log('Usage: watchtower-stresstest [case ...]\nRuns real services in a tiny temporary project owned by Watchtower; no application or running app services required. --root is no longer supported.\nCases:\n' + Object.keys(stages).join('\n'));
} else {
  const selected = positionals.length ? positionals : Object.keys(stages);
  for (const name of selected) assert.ok(Object.hasOwn(stages, name), `Unknown stage: ${name}`);
  await mkdir(output, { recursive: true });
  const lock = await open(lockFile, 'wx').catch(error => {
    if (error.code === 'EEXIST') throw new Error(`Stress lock exists: ${lockFile}. Inspect its PID and project before recovering a force-killed run.`);
    throw error;
  });
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    project = await mkdtemp(resolve(output, 'project-'));
    await lock.writeFile(JSON.stringify({ pid: process.pid, project }));
    await createStressProject(project, packageRoot);
    for (const file of [moduleFile, spec, unrelatedSpec, config, 'src/style.css']) originals.set(file, await readFile(resolve(project, file)));
    moduleOriginal = originals.get(moduleFile).toString();
    specOriginal = originals.get(spec).toString();
    await inspectStatus(0);
    for (const service of services) watchers.push(watch(resolve(project, '.watchtower', service), (_event, file) => {
      if (String(file) === 'service.json') void observe(service);
    }));
    await Promise.all(services.map(observe));
    originalPids = Object.fromEntries([...states].map(([name, state]) => [name, state.server.pid]));
    baseUrl = states.get('vite').server.url;
    assert.ok(baseUrl, 'Isolated Vite URL is missing');
    await requestModule(moduleFile, 0);
    for (const name of selected) {
      ensureRunning();
      currentStage = name;
      const start = observations.length;
      const result = { stage: name, outcome: 'passed' };
      try {
        await stages[name]();
      } catch (error) {
        result.outcome = 'failed';
        result.failure = error.message;
        process.exitCode ||= 1;
      } finally {
        currentStage = `${name}:restore`;
        try {
          await restore();
        } catch (error) {
          result.outcome = 'failed';
          result.failure = `${result.failure ?? ''} Recovery: ${error.message}`;
          process.exitCode ||= 1;
        }
      }
      result.observedTransitions = observations.length - start;
      results.push(result);
      console.log(JSON.stringify(result));
      if (interrupted || services.some(service => states.get(service)?.status !== 'ready')) break;
    }
  } catch (error) {
    console.error(error.stack);
    process.exitCode ||= 1;
  } finally {
    observing = false;
    for (const watcher of watchers) watcher.close();
    try {
      if (project) {
        const stopped = await command('stop');
        assert.equal(stopped.exitCode, 0, `Isolated service shutdown failed: ${stopped.stdout}\n${stopped.stderr}`);
        const report = { at: new Date().toISOString(), project, results, originalPids, observations, interrupted, exitCode: process.exitCode ?? 0 };
        await appendFile(resolve(output, 'reports.jsonl'), JSON.stringify(report) + '\n');
        console.log(JSON.stringify({ summary: { cases: results.length, passed: results.filter(result => result.outcome === 'passed').length, stopped: true, report: resolve(output, 'reports.jsonl') } }));
        if (!process.exitCode) await rm(project, { recursive: true });
        else console.error(`Failed-run project retained for diagnosis: ${project}`);
      }
      await rm(lockFile);
    } finally {
      await lock.close();
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }
}
