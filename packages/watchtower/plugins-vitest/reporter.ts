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
  serviceName?: string;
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

function specificationKey(specification: TestSpecification): string {
  return `${specification.project.name}:${specification.moduleId}`;
}

function moduleGraph(project: TestSpecification['project']) {
  return (project.browser?.vite ?? project.vite)?.moduleGraph;
}

function diagnostic(kind: TestDiagnostic['kind'], error: unknown, details: Pick<TestDiagnostic, 'file' | 'testName'> = {}): TestDiagnostic {
  const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message : String(error);
  const stack = error && typeof error === 'object' && 'stack' in error && typeof error.stack === 'string'
    ? error.stack : undefined;
  return { kind, ...details, message, ...(stack ? { stack } : {}), occurredAt: new Date().toISOString() };
}

function moduleDiagnostics(module: TestModule): TestDiagnostic[] {
  const collectionErrors = module.errors().map(error => diagnostic('collection-error', error, { file: module.relativeModuleId }));
  const testFailures = Array.from(module.children.allTests('failed')).flatMap(test =>
    (test.result().errors ?? []).map(error => diagnostic('test-failure', error, { file: module.relativeModuleId, testName: test.fullName })),
  );
  return [...collectionErrors, ...testFailures];
}

export default class TestServiceReporter implements Reporter {
  private readonly serviceName: string;
  private readonly state: ServiceState<TestDiagnostic>;
  private writes = Promise.resolve();
  private latestCycle = 0;
  private readonly activeCycles: TestCycle[] = [];
  private closeChecks: (() => void) | undefined;
  private readonly moduleFailures = new Map<string, { file: string; diagnostics: TestDiagnostic[] }>();
  private readonly moduleCounts = new Map<string, { file: string; passed: number; failed: number; skipped: number; pending: number }>();
  private runDiagnostics: TestDiagnostic[] = [];
  private validatedInputs: InputSnapshot | undefined;
  private validatedSpecifications = new Set<string>();
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private context?: Parameters<NonNullable<Reporter['onInit']>>[0];
  private readonly options: ReporterOptions;

  constructor(options: ReporterOptions) {
    this.options = options;
    this.serviceName = options.serviceName ?? 'vitest';
    if (!/^[a-z][a-z0-9-]*$/.test(this.serviceName)) throw new Error('Test service name must be a service identifier');
    const now = new Date().toISOString();
    this.state = {
      status: 'pending',
      updatedAt: now,
      server: { pid: process.pid, heartbeatAt: now },
      diagnostics: [],
    };
  }

  private persist(): void {
    const snapshot: ServiceState<TestDiagnostic> = {
      ...this.state, server: { ...this.state.server }, diagnostics: [...this.state.diagnostics],
    };
    this.writes = this.writes.catch(() => undefined).then(() => persistServiceState(this.serviceName, snapshot));
  }

  private affectedSpecifications(inputs: InputSnapshot, specifications: readonly TestSpecification[]): Set<string> | undefined {
    if (!this.validatedInputs || this.runDiagnostics.length > 0) return undefined;
    const keys = new Set(specifications.map(specificationKey));
    if (keys.size !== this.validatedSpecifications.size || [...keys].some(key => !this.validatedSpecifications.has(key))) return undefined;
    if (specifications.some(specification => !moduleGraph(specification.project)?.getModulesByFile(specification.moduleId)?.size)) return undefined;
    const affected = new Set<string>();
    const projects = new Map(specifications.map(specification => [specification.project.name, specification.project]));
    for (const file of new Set([...inputs.files.keys(), ...this.validatedInputs.files.keys()])) {
      if (inputs.files.get(file) === this.validatedInputs.files.get(file)) continue;
      if (!this.options.incrementalFile(file) || !inputs.files.has(file) || !this.validatedInputs.files.has(file)) return undefined;
      const absoluteFile = resolve(file);
      let known = false;
      for (const [projectName, project] of projects) {
        const setupFiles = new Set([...(project.config?.setupFiles ?? []), ...(project.config?.globalSetup ?? [])].map(path => resolve(path)));
        const modules = moduleGraph(project)?.getModulesByFile(absoluteFile);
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

  private startCycle(inputs: InputSnapshot, certifiesRevision: boolean, specifications?: Set<string>): void {
    this.latestCycle += 1;
    this.activeCycles.push({ generation: this.latestCycle, inputs, certifiesRevision, ...(specifications ? { specifications } : {}) });
    this.state.status = 'pending';
    delete this.state.summary;
    this.state.diagnostics = [];
    this.persist();
  }

  private finishCycle(cycle: TestCycle, testModules: readonly TestModule[], reason: TestRunEndReason, unhandledErrors: readonly unknown[]): void {
    if (cycle.generation !== this.latestCycle) return;
    if (cycle.specifications) {
      for (const key of this.moduleCounts.keys()) {
        if (!cycle.specifications.has(key)) this.moduleCounts.delete(key);
      }
    }
    for (const module of testModules) {
      const key = `${module.project.name}:${module.moduleId}`;
      const counts = { file: module.moduleId, passed: 0, failed: 0, skipped: 0, pending: 0 };
      for (const test of module.children.allTests()) counts[test.result().state] += 1;
      this.moduleCounts.set(key, counts);
      const diagnostics = moduleDiagnostics(module);
      if (diagnostics.length > 0) this.moduleFailures.set(key, { file: module.moduleId, diagnostics });
      else this.moduleFailures.delete(key);
    }
    const cycleDiagnostics = unhandledErrors.map(error => diagnostic('unhandled-error', error));
    if (reason !== 'passed' && cycleDiagnostics.length === 0 && testModules.every(module => moduleDiagnostics(module).length === 0)) {
      cycleDiagnostics.push(diagnostic('run-failure', `Vitest run ${reason}.`));
    }
    if (cycle.certifiesRevision || cycleDiagnostics.length > 0) this.runDiagnostics = cycleDiagnostics;
    if (cycle.certifiesRevision) {
      this.state.validatedRevision = cycle.inputs.revision;
      this.validatedInputs = cycle.inputs;
      if (cycle.specifications) this.validatedSpecifications = cycle.specifications;
    }
    this.refreshResult();
  }

  private refreshResult(): void {
    for (const project of this.context?.projects ?? []) {
      const browser = project.browser;
      const baseUrl = browser?.vite.resolvedUrls?.local[0];
      const sessionId = browser?.state?.orchestrators.keys().next().value;
      if (baseUrl && sessionId) {
        const url = new URL('__vitest_test__/', baseUrl);
        url.searchParams.set('sessionId', sessionId);
        this.state.server.url = url.href;
        break;
      }
    }
    this.state.diagnostics = [...this.moduleFailures.values()].flatMap(failure => failure.diagnostics).concat(this.runDiagnostics).slice(0, maxDiagnostics);
    this.state.status = this.moduleFailures.size === 0 && this.runDiagnostics.length === 0 ? 'ready' : 'degraded';
    const totals = { passed: 0, failed: 0, skipped: 0, pending: 0 };
    for (const counts of this.moduleCounts.values()) {
      totals.passed += counts.passed;
      totals.failed += counts.failed;
      totals.skipped += counts.skipped;
      totals.pending += counts.pending;
    }
    const total = totals.passed + totals.failed + totals.skipped + totals.pending;
    const outcomes = Object.entries(totals).filter(([, count]) => count > 0).map(([state, count]) => `${count} ${state}`);
    this.state.summary = `${total} test${total === 1 ? '' : 's'}${outcomes.length > 0 ? ` (${outcomes.join(', ')})` : ''}, ${this.moduleCounts.size} file${this.moduleCounts.size === 1 ? '' : 's'}`;
    this.persist();
  }

  async onInit(context: Parameters<NonNullable<Reporter['onInit']>>[0]) {
    this.context = context;
    context.onClose(async () => {
      this.stop();
      await this.writes;
    });
    process.once('SIGINT', this.stop);
    process.once('SIGTERM', this.stop);
    this.heartbeat = setInterval(() => {
      this.state.server.heartbeatAt = new Date().toISOString();
      this.persist();
    }, heartbeatMs).unref();
    this.closeChecks = await watchServiceChecks(this.serviceName, async () => {
      await context.waitForTestRunEnd();
      if (this.state.validatedRevision === this.options.snapshot().revision) return;
      const revision = this.options.snapshot().revision;
      try {
        for (const file of this.options.tsconfigs) {
          const config = ts.readConfigFile(resolve(file), ts.sys.readFile);
          if (config.error) throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(config.error.messageText, '\n')}`);
        }
        const inputs = this.options.snapshot();
        const specifications = await context.globTestSpecifications();
        const affected = this.affectedSpecifications(inputs, specifications);
        if (affected !== undefined) {
          for (const file of inputs.files.keys()) {
            if (inputs.files.get(file) === this.validatedInputs?.files.get(file)) continue;
            context.invalidateFile(resolve(file));
            for (const project of context.projects) {
              const graph = project.browser?.vite.moduleGraph;
              for (const module of graph?.getModulesByFile(resolve(file)) ?? []) graph?.invalidateModule(module);
            }
          }
          if (affected.size === 0) {
            this.state.validatedRevision = inputs.revision;
            this.validatedInputs = inputs;
            this.refreshResult();
            return;
          }
        } else {
          for (const project of context.projects) {
            const servers = new Set([project.vite, ...(project.browser ? [project.browser.vite] : [])]);
            for (const server of servers) {
              for (const environment of Object.values(server.environments)) environment.moduleGraph.invalidateAll();
            }
          }
        }
        await context.rerunTestSpecifications(affected === undefined ? specifications : specifications.filter(specification => affected.has(specificationKey(specification))));
      } catch (error: unknown) {
        this.runDiagnostics = [diagnostic('run-failure', error)];
        this.state.validatedRevision = revision;
        this.refreshResult();
      }
    });
    this.persist();
  }

  async onTestRunStart(specifications: readonly TestSpecification[] = []) {
    const inputs = this.options.snapshot();
    const expected = this.context ? await this.context.globTestSpecifications() : specifications;
    const selected = new Set(specifications.map(specificationKey));
    const fullRun = selected.size === expected.length
      && expected.every(specification => selected.has(specificationKey(specification)))
      && specifications.every(specification => !specification.testLines?.length);
    const affected = fullRun ? undefined : this.affectedSpecifications(inputs, expected);
    const certifiesRevision = fullRun || (affected !== undefined
      && [...affected].every(key => selected.has(key))
      && specifications.every(specification => !specification.testLines?.length));
    this.startCycle(inputs, certifiesRevision, fullRun ? new Set(expected.map(specificationKey)) : undefined);
  }

  onTestRunEnd(...args: Parameters<TestRunEnd>) {
    const [testModules, unhandledErrors, reason] = args;
    const cycle = this.activeCycles.shift();
    if (cycle !== undefined) this.finishCycle(cycle, testModules, reason, unhandledErrors);
  }

  onTestRemoved(trigger?: string) {
    if (!trigger) return;
    for (const [key, counts] of this.moduleCounts) {
      if (resolve(counts.file) === resolve(trigger)) this.moduleCounts.delete(key);
    }
    for (const [key, failure] of this.moduleFailures) {
      if (resolve(failure.file) === resolve(trigger)) this.moduleFailures.delete(key);
    }
    if (this.state.status !== 'pending') this.refreshResult();
  }

  private readonly stop = (): void => {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.closeChecks?.();
    process.removeListener('SIGINT', this.stop);
    process.removeListener('SIGTERM', this.stop);
  };
}
