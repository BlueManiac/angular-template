import type { Reporter } from 'vitest/reporters';
import { persistServiceState, type ServiceState } from '../service-state';

type TestRunEnd = NonNullable<Reporter['onTestRunEnd']>;
type TestRunEndReason = Parameters<TestRunEnd>[2];
type TestModule = Parameters<TestRunEnd>[0][number];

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
const activeCycles: number[] = [];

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

function startCycle(): void {
  latestCycle += 1;
  activeCycles.push(latestCycle);
  state.status = 'pending';
  state.diagnostics = [];
  persist();
}

function finishCycle(cycle: number, testModules: readonly TestModule[], reason: TestRunEndReason, unhandledErrors: readonly unknown[]): void {
  if (cycle !== latestCycle) {
    return;
  }

  state.status = reason === 'passed' ? 'ready' : 'degraded';
  const diagnostics = reason === 'passed'
    ? []
    : [
      ...testModules.flatMap(moduleDiagnostics),
      ...unhandledErrors.map((error) => diagnostic('unhandled-error', error)),
    ];
  state.diagnostics = [
    ...diagnostics,
    ...(reason === 'passed' || diagnostics.length > 0 ? [] : [diagnostic('run-failure', `Vitest run ${reason}.`)]),
  ].slice(0, maxDiagnostics);
  persist();
}

const heartbeat = setInterval(() => {
  state.server.heartbeatAt = new Date().toISOString();
  persist();
}, heartbeatMs).unref();

class TestServiceReporter implements Reporter {
  onInit() {
    persist();
  }
  onTestRunStart() {
    startCycle();
  }
  onTestRunEnd(...args: Parameters<TestRunEnd>) {
    const [testModules, unhandledErrors, reason] = args;
    const cycle = activeCycles.shift();
    if (cycle !== undefined) {
      return finishCycle(cycle, testModules, reason, unhandledErrors);
    }
  }
}

process.once('SIGINT', () => clearInterval(heartbeat));
process.once('SIGTERM', () => clearInterval(heartbeat));

export default TestServiceReporter;