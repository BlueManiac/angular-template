import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reporter, TestState } from 'vitest/node';
import { persistServiceState } from '../core/service-storage';
import { watchServiceChecks } from '../core/input-revisions';

const mocks = vi.hoisted(() => ({
  persistServiceState: vi.fn().mockResolvedValue(undefined),
  watchServiceChecks: vi.fn().mockResolvedValue(() => undefined),
  serviceInputRevision: vi.fn(() => 'revision-0'),
  serviceInputSnapshot: vi.fn(() => ({ revision: 'revision-0', files: new Map([['src/home.spec.ts', '0'], ['src/users.spec.ts', '0']]) })),
}));

vi.mock('../core/service-storage', () => ({ persistServiceState: mocks.persistServiceState }));
const serviceInputRevision = mocks.serviceInputRevision;
const serviceInputSnapshot = mocks.serviceInputSnapshot;
const reporterOptions = {
  snapshot: serviceInputSnapshot,
  tsconfigs: ['../tsconfig.json', '../tsconfig.spec.json'].map(file => fileURLToPath(new URL(file, import.meta.url))),
  incrementalFile: (file: string) => file.startsWith('src/') && !file.startsWith('src/test/'),
};

vi.mock('../core/input-revisions', () => ({
  watchServiceChecks: mocks.watchServiceChecks,
}));

type TestModule = Parameters<NonNullable<Reporter['onTestRunEnd']>>[0][number];
type TestSpecifications = Parameters<NonNullable<Reporter['onTestRunStart']>>[0];
const reporterClosers: Array<() => void | Promise<void>> = [];
const registerClose = (close: () => void | Promise<void>) => { reporterClosers.push(close); };

function testContext(modules: readonly TestModule[], dependencies: Record<string, string[]> = {}, setupFiles: string[] = [], browser = false) {
  type Node = { file: string; importers: Set<Node> };
  const nodes = new Map<string, Node>();
  const node = (file: string): Node => {
    const path = resolve(file);
    let entry = nodes.get(path);
    if (!entry) {
      entry = { file: path, importers: new Set() };
      nodes.set(path, entry);
    }
    return entry;
  };
  for (const module of modules) node(module.moduleId);
  for (const [file, importers] of Object.entries(dependencies)) {
    for (const importer of importers) node(file).importers.add(node(importer));
  }
  const project = {
    name: 'component',
    config: { setupFiles, globalSetup: [] },
    vite: {
      moduleGraph: { getModulesByFile: (file: string) => !browser && nodes.has(file) ? new Set([nodes.get(file)]) : undefined },
      environments: { ssr: { moduleGraph: { invalidateAll: vi.fn() } } },
    },
    ...(browser ? { browser: { state: { orchestrators: new Map([['browser-session', {}]]) }, vite: {
      resolvedUrls: { local: ['http://localhost:63315/'], network: [] },
      moduleGraph: {
        getModulesByFile: (file: string) => nodes.has(file) ? new Set([nodes.get(file)]) : undefined,
        invalidateModule: vi.fn(),
      },
      environments: { client: { moduleGraph: { invalidateAll: vi.fn() } } },
    } } } : {}),
  };
  const specifications = modules.map(module => ({ ...module, project })) as unknown as TestSpecifications;
  const rerunTestSpecifications = vi.fn().mockResolvedValue(undefined);
  const context = {
    globTestSpecifications: vi.fn().mockResolvedValue(specifications),
    waitForTestRunEnd: vi.fn().mockResolvedValue(undefined),
    invalidateFile: vi.fn(),
    rerunTestSpecifications,
    onClose: vi.fn(registerClose),
    projects: [project],
  } as unknown as Parameters<NonNullable<Reporter['onInit']>>[0];
  return { context, specifications, rerunTestSpecifications, project };
}

function inputs(revision: string, changed: Record<string, string> = {}) {
  vi.mocked(serviceInputRevision).mockReturnValue(revision);
  vi.mocked(serviceInputSnapshot).mockReturnValue({
    revision,
    files: new Map(Object.entries({ 'src/home.spec.ts': '0', 'src/users.spec.ts': '0', ...changed })),
  });
}

function testModule(file: string, failed: boolean, states: TestState[] = []): TestModule {
  return {
    moduleId: resolve(file),
    relativeModuleId: file,
    project: { name: 'component' },
    errors: () => failed ? [new Error(`${file} failed`)] : [],
    children: {
      allTests: (state?: TestState) => states.filter(value => state === undefined || value === state)
        .map(value => ({ fullName: `${file} test`, result: () => ({ state: value }) })),
    },
  } as unknown as TestModule;
}

describe('test service partial reruns', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.mocked(serviceInputRevision).mockReturnValue('revision-0');
    vi.mocked(serviceInputSnapshot).mockImplementation(() => ({
      revision: serviceInputRevision(),
      files: new Map([['src/home.spec.ts', '0'], ['src/users.spec.ts', serviceInputRevision()]]),
    }));
  });

  afterEach(async () => {
    for (const close of reporterClosers.splice(0)) await close();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('does not publish state before reporter initialization', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    new TestServiceReporter(reporterOptions);
    expect(persistServiceState).not.toHaveBeenCalled();
  });

  it('reports discovered tests and outcomes across partial reruns and file removal', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const home = testModule('src/home.spec.ts', false, ['passed', 'skipped', 'pending']);
    const users = testModule('src/users.spec.ts', true, ['passed', 'failed']);
    const fixture = testContext([home, users]);
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd([home, users], [], 'failed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      summary: '5 tests (2 passed, 1 failed, 1 skipped, 1 pending), 2 files',
    }));

    await reporter.onTestRunStart(fixture.specifications.slice(1));
    reporter.onTestRunEnd([testModule('src/users.spec.ts', false, ['passed', 'passed', 'passed'])], [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'ready', summary: '6 tests (4 passed, 1 skipped, 1 pending), 2 files',
    }));
    reporter.onTestRemoved(resolve('src/home.spec.ts'));
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      summary: '3 tests (3 passed), 1 file',
    }));
    reporter.onTestRemoved(resolve('src/users.spec.ts'));
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({ summary: '0 tests, 0 files' }));
  });

  it('replaces suite counts on full discovery and clears the summary while pending', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const home = testModule('src/home.spec.ts', false, ['passed']);
    const users = testModule('src/users.spec.ts', false, ['passed', 'passed']);
    const fixture = testContext([home, users]);
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd([home, users], [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      summary: '3 tests (3 passed), 2 files',
    }));
    vi.mocked(fixture.context.globTestSpecifications).mockResolvedValue(fixture.specifications.slice(0, 1));
    await reporter.onTestRunStart(fixture.specifications.slice(0, 1));
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).not.toHaveProperty('summary'));
    reporter.onTestRunEnd([home], [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      summary: '1 test (1 passed), 1 file',
    }));
  });

  it('registers checks and publishes state under the vitest service name', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const { context } = testContext([]);
    await reporter.onInit(context);

    expect(watchServiceChecks).toHaveBeenCalledWith('vitest', expect.any(Function));
    reporter.onTestRunStart();
    await vi.waitFor(() => expect(persistServiceState).toHaveBeenCalledWith('vitest', expect.objectContaining({ status: 'pending' })));
  });

  it.each(['', '../vitest', 'Browser Tests'])('rejects invalid service identity %j', async serviceName => {
    const { default: TestServiceReporter } = await import('./reporter');
    expect(() => new TestServiceReporter({ ...reporterOptions, serviceName })).toThrow('service identifier');
  });

  it('isolates component and browser results, checks and lifecycle in the same process', async () => {
    vi.useFakeTimers();
    const { default: TestServiceReporter } = await import('./reporter');
    const component = new TestServiceReporter(reporterOptions);
    const browser = new TestServiceReporter({ ...reporterOptions, serviceName: 'vitest-browser' });
    const componentModule = testModule('src/home.spec.ts', false, ['passed']);
    const browserModule = testModule('src/browser.spec.ts', true, ['failed']);
    const componentContext = testContext([componentModule]);
    const browserContext = testContext([browserModule]);
    await component.onInit(componentContext.context);
    await browser.onInit(browserContext.context);
    expect(watchServiceChecks).toHaveBeenCalledWith('vitest-browser', expect.any(Function));
    await browser.onTestRunStart(browserContext.specifications);
    browser.onTestRunEnd([browserModule], [], 'failed');
    await component.onTestRunStart(componentContext.specifications);
    component.onTestRunEnd([componentModule], [], 'passed');
    await vi.advanceTimersByTimeAsync(0);
    const latest = (name: string) => vi.mocked(persistServiceState).mock.calls.filter(call => call[0] === name).at(-1)?.[1];
    expect(latest('vitest')).toMatchObject({ status: 'ready', summary: '1 test (1 passed), 1 file', diagnostics: [] });
    expect(latest('vitest-browser')).toMatchObject({ status: 'degraded', summary: '1 test (1 failed), 1 file' });
    await reporterClosers.shift()?.();
    vi.mocked(persistServiceState).mockClear();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(vi.mocked(persistServiceState).mock.calls.map(call => call[0])).toEqual(['vitest-browser']);
  });

  it('uses browser dependencies to rerun only the importing browser test without recreating its context', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter({ ...reporterOptions, serviceName: 'vitest-browser' });
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules, { 'src/home.ts': ['src/home.spec.ts'] }, [], true);
    inputs('revision-0', { 'src/home.ts': '0' });
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    inputs('revision-1', { 'src/home.ts': '1' });
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications.slice(0, 1));
    expect(fixture.project.browser?.vite.moduleGraph.invalidateModule).toHaveBeenCalledOnce();
    expect(fixture.project.browser?.vite.environments.client.moduleGraph.invalidateAll).not.toHaveBeenCalled();
    expect(fixture.context.onClose).toHaveBeenCalledOnce();
    await reporter.onTestRunStart(fixture.specifications.slice(0, 1));
    reporter.onTestRunEnd(modules.slice(0, 1), [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'ready', validatedRevision: 'revision-1',
      server: { url: 'http://localhost:63315/__vitest_test__/?sessionId=browser-session' },
    }));
  });

  it('invalidates browser and Node environments for a shared configuration change', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter({ ...reporterOptions, serviceName: 'vitest-browser' });
    const modules = [testModule('src/home.spec.ts', false)];
    const fixture = testContext(modules, {}, [], true);
    inputs('revision-0', { 'vitest.config.ts': '0' });
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    inputs('revision-1', { 'vitest.config.ts': '1' });
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.project.vite.environments.ssr.moduleGraph.invalidateAll).toHaveBeenCalledOnce();
    expect(fixture.project.browser?.vite.environments.client.moduleGraph.invalidateAll).toHaveBeenCalledOnce();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications);
  });

  it('closes checks, drains writes and removes heartbeat and signal listeners on reload', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    vi.useFakeTimers();
    const signalListeners = {
      interrupt: process.listenerCount('SIGINT'),
      terminate: process.listenerCount('SIGTERM'),
    };
    const closeChecks = vi.fn();
    vi.mocked(watchServiceChecks).mockResolvedValueOnce(closeChecks);
    const reporter = new TestServiceReporter(reporterOptions);
    const fixture = testContext([]);
    const onClose = vi.fn();
    fixture.context.onClose = onClose;
    await reporter.onInit(fixture.context);
    const close = onClose.mock.lastCall?.[0] as (() => Promise<void>) | undefined;
    expect(close).toBeDefined();
    await close?.();
    expect(closeChecks).toHaveBeenCalledOnce();
    expect(process.listenerCount('SIGINT')).toBe(signalListeners.interrupt);
    expect(process.listenerCount('SIGTERM')).toBe(signalListeners.terminate);
    const writes = vi.mocked(persistServiceState).mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(vi.mocked(persistServiceState).mock.calls).toHaveLength(writes);
  });

  it('retains failures from modules not included in a passing rerun', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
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
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/home.spec.ts', true)], [], 'failed');
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/home.spec.ts', false)], [], 'passed');

    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({ status: 'ready', diagnostics: [] }));
  });

  it('clears failures for removed test files without clearing other failures', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    reporter.onTestRunStart();
    reporter.onTestRunEnd([testModule('src/home.spec.ts', true), testModule('src/users.spec.ts', true)], [], 'failed');
    reporter.onTestRemoved(resolve('src/home.spec.ts'));

    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'degraded',
      diagnostics: [expect.objectContaining({ file: 'src/users.spec.ts' })],
    }));
  });

  it('keeps the last fully validated revision after a partial rerun', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const specifications = modules as unknown as Parameters<NonNullable<Reporter['onTestRunStart']>>[0];
    const context = { globTestSpecifications: vi.fn().mockResolvedValue(specifications), onClose: vi.fn(registerClose) } as unknown as Parameters<NonNullable<Reporter['onInit']>>[0];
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
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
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

  it('certifies a partial run when only that test file changed', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules);
    inputs('revision-0');
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    inputs('revision-1', { 'src/home.spec.ts': '1' });
    await reporter.onTestRunStart(fixture.specifications.slice(0, 1));
    reporter.onTestRunEnd(modules.slice(0, 1), [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({ validatedRevision: 'revision-1' }));
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).not.toHaveBeenCalled();
  });

  it('reruns only the importing test for a local source edit', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules, { 'src/home.ts': ['src/home.spec.ts'] });
    inputs('revision-0', { 'src/home.ts': '0' });
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    inputs('revision-1', { 'src/home.ts': '1' });
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications.slice(0, 1));
    expect(fixture.context.invalidateFile).toHaveBeenCalledWith(resolve('src/home.ts'));
    expect(fixture.project.vite.environments.ssr.moduleGraph.invalidateAll).not.toHaveBeenCalled();
    await reporter.onTestRunStart(fixture.specifications.slice(0, 1));
    reporter.onTestRunEnd(modules.slice(0, 1), [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({ validatedRevision: 'revision-1' }));
  });

  it('requires all importing tests for a shared dependency change', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules, { 'src/shared.ts': ['src/home.spec.ts', 'src/users.spec.ts'] });
    inputs('revision-0', { 'src/shared.ts': '0' });
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    inputs('revision-1', { 'src/shared.ts': '1' });
    await reporter.onTestRunStart(fixture.specifications.slice(0, 1));
    reporter.onTestRunEnd(modules.slice(0, 1), [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({ validatedRevision: 'revision-0' }));
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications);
  });

  it.each(['vitest.config.ts', 'src/test/setup.ts', 'src/unknown.ts'])('falls back to full validation for %s', async file => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules);
    inputs('revision-0', { [file]: '0' });
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    inputs('revision-1', { [file]: '1' });
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications);
    expect(fixture.project.vite.environments.ssr.moduleGraph.invalidateAll).toHaveBeenCalledOnce();
  });

  it('falls back when an unrelated test loses its module graph entry', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules);
    inputs('revision-0');
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    const getModulesByFile = fixture.project.vite.moduleGraph.getModulesByFile;
    vi.spyOn(fixture.project.vite.moduleGraph, 'getModulesByFile').mockImplementation(file =>
      file === resolve('src/users.spec.ts') ? undefined : getModulesByFile(file));
    inputs('revision-1', { 'src/home.spec.ts': '1' });
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications);
  });

  it('falls back for transitive setup dependencies', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules, { 'src/setup-helper.ts': ['src/test/setup.ts'] }, ['src/test/setup.ts']);
    inputs('revision-0', { 'src/setup-helper.ts': '0' });
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [], 'passed');
    inputs('revision-1', { 'src/setup-helper.ts': '1' });
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications);
  });

  it('retains unhandled run errors until a full validation clears them', async () => {
    const { default: TestServiceReporter } = await import('./reporter');
    const reporter = new TestServiceReporter(reporterOptions);
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules);
    inputs('revision-0');
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [{ name: 'Error', message: 'Global test error' }], 'failed');
    inputs('revision-1', { 'src/home.spec.ts': '1' });
    await reporter.onTestRunStart(fixture.specifications.slice(0, 1));
    reporter.onTestRunEnd(modules.slice(0, 1), [], 'passed');
    await vi.waitFor(() => expect(vi.mocked(persistServiceState).mock.lastCall?.[1]).toMatchObject({
      status: 'degraded', diagnostics: [expect.objectContaining({ message: 'Global test error' })],
    }));
    await vi.mocked(watchServiceChecks).mock.lastCall?.[1]();
    expect(fixture.rerunTestSpecifications).toHaveBeenCalledWith(fixture.specifications);
  });
});