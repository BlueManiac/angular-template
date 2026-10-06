import { resolve } from 'node:path';
import ts from 'typescript';
import type { Reporter } from 'vitest/reporters';
import { serviceInputRevision, watchServiceChecks } from '../service-inputs';
import { persistServiceState, type ServiceState } from '../service-state';

type TestRunEnd = NonNullable<Reporter['onTestRunEnd']>;
type TestRunEndReason = Parameters<TestRunEnd>[2];
type TestModule = Parameters<TestRunEnd>[0][number];
type TestSpecification = Parameters<NonNullable<Reporter['onTestRunStart']>>[0][number];
type TestCycle = { generation: number; revision: string; fullRun: boolean };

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
let runDiagnostics: TestDiagnostic[] = [];

function persist(): void {
  const snapshot: ServiceState<TestDiagnostic> = {
    ...state,
    server: { ...state.server },
    diagnostics: [...state.diagnostics],
  };
  writes = writes.catch(() => undefined).then(() => persistServiceState('test', snapshot));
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

function startCycle(revision: string, fullRun: boolean): void {
  latestCycle += 1;
  activeCycles.push({ generation: latestCycle, revision, fullRun });
  state.status = 'pending';
  state.diagnostics = [];
  persist();
}

function finishCycle(cycle: TestCycle, testModules: readonly TestModule[], reason: TestRunEndReason, unhandledErrors: readonly unknown[]): void {
  if (cycle.generation !== latestCycle) {
    return;
  }

  for (const module of testModules) {
    const key = `${module.project.name}:${module.moduleId}`;
    const diagnostics = moduleDiagnostics(module);
    if (diagnostics.length > 0) {
      moduleFailures.set(key, { file: module.moduleId, diagnostics });
    } else {
      moduleFailures.delete(key);
    }
  }
  runDiagnostics = unhandledErrors.map((error) => diagnostic('unhandled-error', error));
  if (reason !== 'passed' && runDiagnostics.length === 0 && testModules.every((module) => moduleDiagnostics(module).length === 0)) {
    runDiagnostics.push(diagnostic('run-failure', `Vitest run ${reason}.`));
  }
  if (cycle.fullRun) state.validatedRevision = cycle.revision;
  refreshResult();
}

function refreshResult(): void {
  state.diagnostics = [...moduleFailures.values()].flatMap((failure) => failure.diagnostics).concat(runDiagnostics).slice(0, maxDiagnostics);
  state.status = moduleFailures.size === 0 && runDiagnostics.length === 0 ? 'ready' : 'degraded';
  persist();
}

const heartbeat = setInterval(() => {
  state.server.heartbeatAt = new Date().toISOString();
  persist();
}, heartbeatMs).unref();

class TestServiceReporter implements Reporter {
  private context?: Parameters<NonNullable<Reporter['onInit']>>[0];

  async onInit(context: Parameters<NonNullable<Reporter['onInit']>>[0]) {
    this.context = context;
    closeChecks = await watchServiceChecks('test', async () => {
      await context.waitForTestRunEnd();
      if (state.validatedRevision !== serviceInputRevision('test')) {
        const revision = serviceInputRevision('test');
        try {
          for (const file of ['tsconfig.json', 'tsconfig.app.json', 'tsconfig.spec.json']) {
            const config = ts.readConfigFile(resolve(file), ts.sys.readFile);
            if (config.error) {
              throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(config.error.messageText, '\n')}`);
            }
          }
          for (const environment of Object.values(context.vite.environments)) {
            environment.moduleGraph.invalidateAll();
          }
          await context.rerunTestSpecifications(await context.globTestSpecifications());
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
    const revision = serviceInputRevision('test');
    const expected = this.context ? await this.context.globTestSpecifications() : specifications;
    const selected = new Set(specifications.map(specification => `${specification.project.name}:${specification.moduleId}`));
    const fullRun = selected.size === expected.length
      && expected.every(specification => selected.has(`${specification.project.name}:${specification.moduleId}`))
      && specifications.every(specification => !specification.testLines?.length);
    startCycle(revision, fullRun);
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
  clearInterval(heartbeat);
  closeChecks?.();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

export default TestServiceReporter;