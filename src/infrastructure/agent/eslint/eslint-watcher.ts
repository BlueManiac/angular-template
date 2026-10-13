import { relative, resolve } from 'node:path';
import chokidar from 'chokidar';
import { ESLint } from 'eslint';
import { serviceInputRevision, serviceInputSnapshot, watchServiceChecks } from '../service-inputs';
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
let eslint: ESLint | undefined;
let validatedInputs: ReturnType<typeof serviceInputSnapshot> | undefined;
let fileResults = new Map<string, Awaited<ReturnType<ESLint['lintFiles']>>[number]>();

function persist(): void {
  const snapshot: ServiceState = {
    ...state,
    server: { ...state.server },
    diagnostics: [...state.diagnostics],
  };
  writes = writes
    .catch(() => undefined)
    .then(() => persistServiceState('eslint', snapshot))
    .catch((error: unknown) => console.error(`ESLint: unable to persist service state: ${formatError(error)}`));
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
  const inputs = serviceInputSnapshot('eslint');
  const changed = [...new Set([...inputs.files.keys(), ...(validatedInputs?.files.keys() ?? [])])]
    .filter(file => inputs.files.get(file) !== validatedInputs?.files.get(file));
  const fullRun = !eslint || !validatedInputs || changed.some(file =>
    (!file.startsWith('src/') && !file.startsWith('scripts/'))
    || /(^|\/)(eslint\.config\.[^/]+|tsconfig[^/]*\.json|\.eslintignore)$/.test(file));
  state.status = 'pending';
  state.diagnostics = [];
  console.log(fullRun ? 'ESLint: checking project...' : `ESLint: checking ${changed.length} changed files...`);
  persist();

  try {
    if (fullRun || !eslint) eslint = new ESLint({ warnIgnored: false });
    const files = changed.filter(file => inputs.files.has(file)).map(file => resolve(file));
    const checked = fullRun ? await eslint.lintFiles(['.']) : files.length > 0 ? await eslint.lintFiles(files) : [];
    const nextResults = fullRun ? new Map<string, (typeof checked)[number]>() : new Map(fileResults);
    for (const file of changed) nextResults.delete(resolve(file));
    for (const result of checked) nextResults.set(result.filePath, result);
    fileResults = nextResults;
    validatedInputs = inputs;
    const results = [...fileResults.values()];
    const errors = results.reduce((total, result) => total + result.errorCount, 0);
    const errorDiagnostics = formatDiagnostics(results, 2);
    const warningDiagnostics = formatDiagnostics(results, 1);
    state.status = errors === 0 ? 'ready' : 'degraded';
    state.validatedRevision = inputs.revision;
    state.diagnostics = errorDiagnostics.slice(0, maxDiagnostics);

    if (errors > 0) {
      console.error(`ESLint: ${errors} errors`);
      for (const diagnostic of state.diagnostics) {
        console.error(diagnostic);
      }
    } else {
      const warnings = warningDiagnostics.length;
      console.log(warnings === 0 ? 'ESLint: ready' : `ESLint: ready (${warnings} warnings)`);
    }
    for (const diagnostic of warningDiagnostics.slice(0, maxDiagnostics)) {
      console.warn(diagnostic);
    }
  } catch (error: unknown) {
    eslint = undefined;
    state.status = 'error';
    state.validatedRevision = inputs.revision;
    state.diagnostics = [formatError(error)];
    console.error(`ESLint: ${state.diagnostics[0]}`);
  } finally {
    linting = false;
    persist();
    if (rerunRequested || serviceInputRevision('eslint') !== inputs.revision) {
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

const closeChecks = await watchServiceChecks('eslint', () => {
  if (state.status !== 'pending' && state.validatedRevision !== serviceInputRevision('eslint')) {
    scheduleLint();
  }
});
const watcher = chokidar.watch(watchedPaths, { ignoreInitial: true });
watcher.on('all', () => {
  if (state.validatedRevision !== serviceInputRevision('eslint')) scheduleLint();
});
watcher.on('ready', () => void runLint());
watcher.on('error', (error: unknown) => {
  state.status = 'error';
  state.diagnostics = [formatError(error)];
  console.error(`ESLint watcher: ${state.diagnostics[0]}`);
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
  process.exit(0);
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
persist();