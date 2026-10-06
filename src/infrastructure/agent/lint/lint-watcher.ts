import { relative } from 'node:path';
import chokidar from 'chokidar';
import { ESLint } from 'eslint';
import { serviceInputRevision, watchServiceChecks } from '../service-inputs';
import { persistServiceState, type ServiceState } from '../service-state';

const heartbeatMs = 15_000;
const debounceMs = 150;
const maxDiagnostics = 10;
const watchedPaths = [
  'src',
  'scripts',
  'eslint.config.mjs',
  'package.json',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.spec.json',
  'vite.config.ts',
  'vitest.config.ts',
  'vitest.browser.config.ts',
  'drizzle.config.ts',
];

const now = new Date().toISOString();
const state: ServiceState = {
  status: 'pending',
  updatedAt: now,
  server: { pid: process.pid, heartbeatAt: now },
  diagnostics: [],
};
let writes = Promise.resolve();
let debounceTimer: ReturnType<typeof setTimeout> | undefined;
let linting = false;
let rerunRequested = false;

function persist(): void {
  const snapshot: ServiceState = {
    ...state,
    server: { ...state.server },
    diagnostics: [...state.diagnostics],
  };
  writes = writes
    .catch(() => undefined)
    .then(() => persistServiceState('lint', snapshot))
    .catch((error: unknown) => console.error(`Lint: unable to persist service state: ${formatError(error)}`));
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatDiagnostics(results: Awaited<ReturnType<ESLint['lintFiles']>>, severity: 1 | 2): string[] {
  return results.flatMap((result) => result.messages.filter((message) => message.severity === severity).map((message) => {
    const location = message.line === undefined ? '' : `:${message.line}:${message.column ?? 1}`;
    const severity = message.severity === 2 ? 'error' : 'warning';
    const rule = message.ruleId ? ` ${message.ruleId}` : '';
    return `${relative(process.cwd(), result.filePath)}${location} ${severity}${rule}: ${message.message}`;
  }));
}

async function runLint(): Promise<void> {
  if (linting) {
    rerunRequested = true;
    return;
  }

  linting = true;
  const revision = serviceInputRevision('lint');
  state.status = 'pending';
  state.diagnostics = [];
  console.log('Lint: checking...');
  persist();

  try {
    const eslint = new ESLint();
    const results = await eslint.lintFiles(['.']);
    const errors = results.reduce((total, result) => total + result.errorCount, 0);
    const errorDiagnostics = formatDiagnostics(results, 2);
    const warningDiagnostics = formatDiagnostics(results, 1);
    state.status = errors === 0 ? 'ready' : 'degraded';
    state.validatedRevision = revision;
    state.diagnostics = errorDiagnostics.slice(0, maxDiagnostics);

    if (errors > 0) {
      console.error(`Lint: ${errors} errors`);
      for (const diagnostic of state.diagnostics) {
        console.error(diagnostic);
      }
    } else {
      const warnings = results.reduce((total, result) => total + result.warningCount, 0);
      console.log(warnings === 0 ? 'Lint: ready' : `Lint: ready (${warnings} warnings)`);
    }
    for (const diagnostic of warningDiagnostics.slice(0, maxDiagnostics)) {
      console.warn(diagnostic);
    }
  } catch (error: unknown) {
    state.status = 'error';
    state.validatedRevision = revision;
    state.diagnostics = [formatError(error)];
    console.error(`Lint: ${state.diagnostics[0]}`);
  } finally {
    linting = false;
    persist();
    if (rerunRequested) {
      rerunRequested = false;
      scheduleLint();
    }
  }
}

function scheduleLint(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    void runLint();
  }, debounceMs);
}

const watcher = chokidar.watch(watchedPaths, { ignoreInitial: true });
const closeChecks = await watchServiceChecks('lint', () => {
  if (state.status !== 'pending' && state.validatedRevision !== serviceInputRevision('lint')) {
    scheduleLint();
  }
});
watcher.on('all', scheduleLint);
watcher.on('ready', () => void runLint());
watcher.on('error', (error: unknown) => {
  state.status = 'error';
  state.diagnostics = [formatError(error)];
  console.error(`Lint watcher: ${state.diagnostics[0]}`);
  persist();
});

const heartbeat = setInterval(() => {
  state.server.heartbeatAt = new Date().toISOString();
  persist();
}, heartbeatMs).unref();

async function stop(): Promise<void> {
  closeChecks();
  clearInterval(heartbeat);
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  await watcher.close();
  await writes;
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
persist();