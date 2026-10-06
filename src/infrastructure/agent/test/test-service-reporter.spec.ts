import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reporter } from 'vitest/reporters';
import { persistServiceState } from '../service-state';
import { serviceInputRevision } from '../service-inputs';

vi.mock('../service-state', () => ({ persistServiceState: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../service-inputs', () => ({
  serviceInputRevision: vi.fn(() => 'revision-0'),
  watchServiceChecks: vi.fn().mockResolvedValue(() => undefined),
}));

type TestModule = Parameters<NonNullable<Reporter['onTestRunEnd']>>[0][number];

function testModule(file: string, failed: boolean): TestModule {
  return {
    moduleId: resolve(file),
    relativeModuleId: file,
    project: { name: 'component' },
    errors: () => failed ? [new Error(`${file} failed`)] : [],
    children: { allTests: () => [] },
  } as unknown as TestModule;
}

describe('test service partial reruns', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.mocked(serviceInputRevision).mockReturnValue('revision-0');
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('retains failures from modules not included in a passing rerun', async () => {
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/home.spec.ts', true)], [], 'failed');
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/users.spec.ts', false)], [], 'passed');

    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'degraded',
      diagnostics: [expect.objectContaining({ file: 'src/home.spec.ts' })],
    }));
  });

  it('clears a failure when that module passes', async () => {
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/home.spec.ts', true)], [], 'failed');
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/home.spec.ts', false)], [], 'passed');

    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({ status: 'ready', diagnostics: [] }));
  });

  it('clears failures for removed test files without clearing other failures', async () => {
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/home.spec.ts', true), testModule('src/users.spec.ts', true)], [], 'failed');
    reporter.onTestRemoved(resolve('src/home.spec.ts'));

    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'degraded',
      diagnostics: [expect.objectContaining({ file: 'src/users.spec.ts' })],
    }));
  });

  it('keeps the last fully validated revision after a partial rerun', async () => {
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const specifications = modules as unknown as Parameters<NonNullable<Reporter['onTestRunStart']>>[0];
    const context = { globTestSpecifications: vi.fn().mockResolvedValue(specifications) } as unknown as Parameters<NonNullable<Reporter['onInit']>>[0];
    await reporter.onInit(context);
    await reporter.onTestRunStart(specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    vi.mocked(serviceInputRevision).mockReturnValue('revision-1');
    await reporter.onTestRunStart(specifications.slice(0, 1));
    reporter.onTestRunEnd(modules.slice(0, 1), [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'ready', validatedRevision: 'revision-0',
    }));

    await reporter.onTestRunStart(specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'ready', validatedRevision: 'revision-1',
    }));
  });

  it('does not certify a full revision when only selected test lines ran', async () => {
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
    const module = testModule('src/home.spec.ts', false);
    const specifications = [module] as unknown as Parameters<NonNullable<Reporter['onTestRunStart']>>[0];
    await reporter.onTestRunStart(specifications);
    reporter.onTestRunEnd([module], [], 'passed');
    vi.mocked(serviceInputRevision).mockReturnValue('revision-1');
    const focused = [{ ...specifications[0], testLines: [1] }] as unknown as typeof specifications;
    await reporter.onTestRunStart(focused);
    reporter.onTestRunEnd([module], [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({ validatedRevision: 'revision-0' }));
  });
});