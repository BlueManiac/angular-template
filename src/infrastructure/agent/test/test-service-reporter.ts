import type { Reporter } from 'vitest/reporters';
import { persistServiceState, type ServiceState } from '../service-state';

type TestRunEnd = NonNullable<Reporter['onTestRunEnd']>;
type TestRunEndReason = Parameters<TestRunEnd>[2];

const heartbeatMs = 15_000;
const maxDiagnostics = 10;

const now = new Date().toISOString();
const state: ServiceState = {
  status: 'pending',
  updatedAt: now,
  server: { pid: process.pid, heartbeatAt: now },
  diagnostics: [],
};
let writes = Promise.resolve();
let generation = 0;

function persist(): void {
  writes = writes.catch(() => undefined).then(() => persistServiceState('test', state));
}

function formatError(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return String(error);
}

function startCycle(): void {
  generation += 1;
  state.status = 'pending';
  state.diagnostics = [];
  persist();
}

function finishCycle(reason: TestRunEndReason, unhandledErrors: readonly unknown[], cycleGeneration: number): void {
  if (cycleGeneration !== generation) {
    return;
  }

  state.status = reason === 'passed' ? 'ready' : 'degraded';
  state.diagnostics = [
    ...(reason === 'passed' ? [] : [`Vitest run ${reason}.`]),
    ...unhandledErrors.map(formatError),
  ].slice(0, maxDiagnostics);
  if (cycleGeneration === generation) {
    persist();
  }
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
    const [, unhandledErrors, reason] = args;
    const cycleGeneration = generation;
    return finishCycle(reason, unhandledErrors, cycleGeneration);
  }
}

process.once('SIGINT', () => clearInterval(heartbeat));
process.once('SIGTERM', () => clearInterval(heartbeat));

export default TestServiceReporter;