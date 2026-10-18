import { resolve } from 'node:path';
import ts from 'typescript';
import type { Reporter } from 'vitest/node';
import type { ModuleNode } from 'vite';
import { watchServiceChecks } from '../core/input-revisions.ts';
import { persistServiceState, type ServiceState } from '../core/service-storage.ts';
import type { InputSnapshot } from '../core/types.ts';

type TestRunEnd = NonNullable<Reporter['onTestRunEnd']>;
type TestRunEndReason = Parameters<TestRunEnd>[2];
type TestModule = Parameters<TestRunEnd>[0][number];
type TestSpecification = Parameters<NonNullable<Reporter['onTestRunStart']>>[0][number];
type ReporterOptions = {
  snapshot: () => InputSnapshot;
  tsconfigs: readonly string[];
  incrementalFile: (file: string) => boolean;
};
type TestCycle = { generation: number; inputs: InputSnapshot; certifiesRevision: boolean; specifications?: Set<string> };

type TestDiagnostic = {
  kind: 'collection-error' | 'run-failure' | 'test-failure' | 'unhandled-error';
  message: string;
  file?: string;
  testName?: string;
  stack?: string;
  occurredAt: string;
};

const heartbeatMs = 15_000;
const maxDiagnostics = 10;

const now = new Date().toISOString();
const state: ServiceState<TestDiagnostic> = {
  status: 'pending',
  updatedAt: now,
  server: { pid: process.pid, heartbeatAt: now },
  diagnostics: [],
};
let writes = Promise.resolve();
let latestCycle = 0;
const activeCycles: TestCycle[] = [];
let closeChecks: (() => void) | undefined;
const moduleFailures = new Map<string, { file: string; diagnostics: TestDiagnostic[] }>();
const moduleCounts = new Map<string, { file: string; passed: number; failed: number; skipped: number; pending: number }>();
let runDiagnostics: TestDiagnostic[] = [];
let validatedInputs: InputSnapshot | undefined;
let validatedSpecifications = new Set<string>();

function specificationKey(specification: TestSpecification): string {
  return `${specification.project.name}:${specification.moduleId}`;
}

function affectedSpecifications(inputs: InputSnapshot, specifications: readonly TestSpecification[], incrementalFile: ReporterOptions['incrementalFile']): Set<string> | undefined {
  if (!validatedInputs || runDiagnostics.length > 0) return undefined;
  const keys = new Set(specifications.map(specificationKey));
  if (keys.size !== validatedSpecifications.size || [...keys].some(key => !validatedSpecifications.has(key))) return undefined;
  if (specifications.some(specification => !specification.project.vite?.moduleGraph.getModulesByFile(specification.moduleId)?.size)) return undefined;
  const affected = new Set<string>();
  const projects = new Map(specifications.map(specification => [specification.project.name, specification.project]));
  for (const file of new Set([...inputs.files.keys(), ...validatedInputs.files.keys()])) {
    if (inputs.files.get(file) === validatedInputs.files.get(file)) continue;
    if (!incrementalFile(file) || !inputs.files.has(file) || !validatedInputs.files.has(file)) return undefined;
    const absoluteFile = resolve(file);
    let known = false;
    for (const [projectName, project] of projects) {
      const setupFiles = new Set([...(project.config?.setupFiles ?? []), ...(project.config?.globalSetup ?? [])].map(path => resolve(path)));
      const modules = project.vite?.moduleGraph.getModulesByFile(absoluteFile);
      if (!modules?.size) continue;
      known = true;
      const visited = new Set<ModuleNode>();
      let globalDependency = false;
      const visit = (module: ModuleNode): void => {
        if (visited.has(module)) return;
        visited.add(module);
        if (module.file && setupFiles.has(module.file)) globalDependency = true;
        const key = `${projectName}:${module.file}`;
        if (keys.has(key)) affected.add(key);
        for (const importer of module.importers) visit(importer);
      };
      for (const module of modules) visit(module);
      if (globalDependency) return undefined;
    }
    if (!known) return undefined;
  }
  return affected;
}

function persist(): void {
  const snapshot: ServiceState<TestDiagnostic> = {
    ...state,
    server: { ...state.server },
    diagnostics: [...state.diagnostics],
  };
  writes = writes.catch(() => undefined).then(() => persistServiceState('vitest', snapshot));
}

function formatError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return String(error);
}

function errorStack(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'stack' in error && typeof error.stack === 'string') {
    return error.stack;
  }
  return undefined;
}

function diagnostic(kind: TestDiagnostic['kind'], error: unknown, details: Pick<TestDiagnostic, 'file' | 'testName'> = {}): TestDiagnostic {
  const stack = errorStack(error);
  return {
    kind,
    ...details,
    message: formatError(error),
    ...(stack ? { stack } : {}),
    occurredAt: new Date().toISOString(),
  };
}

function moduleDiagnostics(module: TestModule): TestDiagnostic[] {
  const collectionErrors = module.errors().map((error) => diagnostic('collection-error', error, { file: module.relativeModuleId }));
  const testFailures = Array.from(module.children.allTests('failed')).flatMap((test) =>
    (test.result().errors ?? []).map((error) => diagnostic('test-failure', error, { file: module.relativeModuleId, testName: test.fullName })),
  );
  return [...collectionErrors, ...testFailures];
}

function startCycle(inputs: InputSnapshot, certifiesRevision: boolean, specifications?: Set<string>): void {
  latestCycle += 1;
  activeCycles.push({ generation: latestCycle, inputs, certifiesRevision, ...(specifications ? { specifications } : {}) });
  state.status = 'pending';
  delete state.summary;
  state.diagnostics = [];
  persist();
}

function finishCycle(cycle: TestCycle, testModules: readonly TestModule[], reason: TestRunEndReason, unhandledErrors: readonly unknown[]): void {
  if (cycle.generation !== latestCycle) {
    return;
  }

  if (cycle.specifications) {
    for (const key of moduleCounts.keys()) {
      if (!cycle.specifications.has(key)) moduleCounts.delete(key);
    }
  }
  for (const module of testModules) {
    const key = `${module.project.name}:${module.moduleId}`;
    const counts = { file: module.moduleId, passed: 0, failed: 0, skipped: 0, pending: 0 };
    for (const test of module.children.allTests()) counts[test.result().state] += 1;
    moduleCounts.set(key, counts);
    const diagnostics = moduleDiagnostics(module);
    if (diagnostics.length > 0) {
      moduleFailures.set(key, { file: module.moduleId, diagnostics });
    } else {
      moduleFailures.delete(key);
    }
  }
  const cycleDiagnostics = unhandledErrors.map((error) => diagnostic('unhandled-error', error));
  if (reason !== 'passed' && cycleDiagnostics.length === 0 && testModules.every((module) => moduleDiagnostics(module).length === 0)) {
    cycleDiagnostics.push(diagnostic('run-failure', `Vitest run ${reason}.`));
  }
  if (cycle.certifiesRevision || cycleDiagnostics.length > 0) runDiagnostics = cycleDiagnostics;
  if (cycle.certifiesRevision) {
    state.validatedRevision = cycle.inputs.revision;
    validatedInputs = cycle.inputs;
    if (cycle.specifications) validatedSpecifications = cycle.specifications;
  }
  refreshResult();
}

function refreshResult(): void {
  state.diagnostics = [...moduleFailures.values()].flatMap((failure) => failure.diagnostics).concat(runDiagnostics).slice(0, maxDiagnostics);
  state.status = moduleFailures.size === 0 && runDiagnostics.length === 0 ? 'ready' : 'degraded';
  const totals = { passed: 0, failed: 0, skipped: 0, pending: 0 };
  for (const counts of moduleCounts.values()) {
    totals.passed += counts.passed;
    totals.failed += counts.failed;
    totals.skipped += counts.skipped;
    totals.pending += counts.pending;
  }
  const total = totals.passed + totals.failed + totals.skipped + totals.pending;
  const outcomes = Object.entries(totals).filter(([, count]) => count > 0).map(([state, count]) => `${count} ${state}`);
  state.summary = `${total} test${total === 1 ? '' : 's'}${outcomes.length > 0 ? ` (${outcomes.join(', ')})` : ''}, ${moduleCounts.size} file${moduleCounts.size === 1 ? '' : 's'}`;
  persist();
}

let heartbeat: ReturnType<typeof setInterval> | undefined;

class TestServiceReporter implements Reporter {
  private context?: Parameters<NonNullable<Reporter['onInit']>>[0];

  private readonly options: ReporterOptions;

  constructor(options: ReporterOptions) {
    this.options = options;
  }

  async onInit(context: Parameters<NonNullable<Reporter['onInit']>>[0]) {
    this.context = context;
    context.onClose(async () => {
      stop();
      await writes;
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    heartbeat = setInterval(() => {
      state.server.heartbeatAt = new Date().toISOString();
      persist();
    }, heartbeatMs).unref();
    closeChecks = await watchServiceChecks('vitest', async () => {
      await context.waitForTestRunEnd();
      if (state.validatedRevision !== this.options.snapshot().revision) {
        const revision = this.options.snapshot().revision;
        try {
          for (const file of this.options.tsconfigs) {
            const config = ts.readConfigFile(resolve(file), ts.sys.readFile);
            if (config.error) {
              throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(config.error.messageText, '\n')}`);
            }
          }
          const inputs = this.options.snapshot();
          const specifications = await context.globTestSpecifications();
          const affected = affectedSpecifications(inputs, specifications, this.options.incrementalFile);
          if (affected !== undefined) {
            for (const file of inputs.files.keys()) {
              if (inputs.files.get(file) !== validatedInputs?.files.get(file)) context.invalidateFile(resolve(file));
            }
            if (affected.size === 0) {
              state.validatedRevision = inputs.revision;
              validatedInputs = inputs;
              refreshResult();
              return;
            }
          } else {
            for (const project of context.projects) {
              for (const environment of Object.values(project.vite.environments)) environment.moduleGraph.invalidateAll();
            }
          }
          await context.rerunTestSpecifications(affected === undefined ? specifications : specifications.filter(specification => affected.has(specificationKey(specification))));
        } catch (error: unknown) {
          runDiagnostics = [diagnostic('run-failure', error)];
          state.validatedRevision = revision;
          refreshResult();
        }
      }
    });
    persist();
  }
  async onTestRunStart(specifications: readonly TestSpecification[] = []) {
    const inputs = this.options.snapshot();
    const expected = this.context ? await this.context.globTestSpecifications() : specifications;
    const selected = new Set(specifications.map(specificationKey));
    const fullRun = selected.size === expected.length
      && expected.every(specification => selected.has(specificationKey(specification)))
      && specifications.every(specification => !specification.testLines?.length);
    const affected = fullRun ? undefined : affectedSpecifications(inputs, expected, this.options.incrementalFile);
    const certifiesRevision = fullRun || (affected !== undefined
      && [...affected].every(key => selected.has(key))
      && specifications.every(specification => !specification.testLines?.length));
    startCycle(inputs, certifiesRevision, fullRun ? new Set(expected.map(specificationKey)) : undefined);
  }
  onTestRunEnd(...args: Parameters<TestRunEnd>) {
    const [testModules, unhandledErrors, reason] = args;
    const cycle = activeCycles.shift();
    if (cycle !== undefined) {
      return finishCycle(cycle, testModules, reason, unhandledErrors);
    }
  }
  onTestRemoved(trigger?: string) {
    if (!trigger) {
      return;
    }
    for (const [key, counts] of moduleCounts) {
      if (resolve(counts.file) === resolve(trigger)) moduleCounts.delete(key);
    }
    for (const [key, failure] of moduleFailures) {
      if (resolve(failure.file) === resolve(trigger)) {
        moduleFailures.delete(key);
      }
    }
    if (state.status !== 'pending') {
      refreshResult();
    }
  }
}

function stop(): void {
  if (heartbeat) clearInterval(heartbeat);
  closeChecks?.();
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}

export default TestServiceReporter;