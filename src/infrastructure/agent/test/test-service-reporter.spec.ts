import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reporter } from 'vitest/reporters';
import { persistServiceState } from '../service-state';
import { serviceInputRevision, serviceInputSnapshot, watchServiceChecks } from '../service-inputs';

vi.mock('../service-state', () => ({ persistServiceState: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../service-inputs', () => ({
  serviceInputRevision: vi.fn(() => 'revision-0'),
  serviceInputSnapshot: vi.fn(() => ({ revision: 'revision-0', files: new Map([['src/home.spec.ts', '0'], ['src/users.spec.ts', '0']]) })),
  watchServiceChecks: vi.fn().mockResolvedValue(() => undefined),
}));

type TestModule = Parameters<NonNullable<Reporter['onTestRunEnd']>>[0][number];
type TestSpecifications = Parameters<NonNullable<Reporter['onTestRunStart']>>[0];

function testContext(modules: readonly TestModule[], dependencies: Record<string, string[]> = {}, setupFiles: string[] = []) {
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
      moduleGraph: { getModulesByFile: (file: string) => nodes.has(file) ? new Set([nodes.get(file)]) : undefined },
      environments: { ssr: { moduleGraph: { invalidateAll: vi.fn() } } },
    },
  };
  const specifications = modules.map(module => ({ ...module, project })) as unknown as TestSpecifications;
  const rerunTestSpecifications = vi.fn().mockResolvedValue(undefined);
  const context = {
    globTestSpecifications: vi.fn().mockResolvedValue(specifications),
    waitForTestRunEnd: vi.fn().mockResolvedValue(undefined),
    invalidateFile: vi.fn(),
    rerunTestSpecifications,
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
    vi.mocked(serviceInputSnapshot).mockImplementation(() => ({
      revision: serviceInputRevision('test'),
      files: new Map([['src/home.spec.ts', '0'], ['src/users.spec.ts', serviceInputRevision('test')]]),
    }));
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

  it('certifies a partial run when only that test file changed', async () => {
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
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
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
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
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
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
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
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
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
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
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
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
    const { default: TestServiceReporter } = await import('./test-service-reporter');
    const reporter = new TestServiceReporter();
    const modules = [testModule('src/home.spec.ts', false), testModule('src/users.spec.ts', false)];
    const fixture = testContext(modules);
    inputs('revision-0');
    await reporter.onInit(fixture.context);
    await reporter.onTestRunStart(fixture.specifications);
    reporter.onTestRunEnd(modules, [new Error('Global test error')], 'failed');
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