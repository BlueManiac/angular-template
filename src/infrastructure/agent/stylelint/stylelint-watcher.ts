import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import chokidar from 'chokidar';
import stylelint from 'stylelint';
import { serviceInputRevision, serviceInputSnapshot, watchServiceChecks } from '../service-inputs';
import { persistServiceState, type ServiceState } from '../service-state';

const heartbeatMs = 15_000;
const debounceMs = 150;
const maxDiagnostics = 10;
const serviceName = 'stylelint';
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
let stopping = false;
let validatedInputs: ReturnType<typeof serviceInputSnapshot> | undefined;
let fileResults = new Map<string, stylelint.LintResult>();

function persist(): void {
  const snapshot: ServiceState = { ...state, server: { ...state.server }, diagnostics: [...state.diagnostics] };
  writes = writes.catch(() => undefined)
    .then(() => persistServiceState(serviceName, snapshot))
    .catch((error: unknown) => console.error('Stylelint: unable to persist service state:', error));
}

function diagnostics(results: stylelint.LintResult[], severity: 'error' | 'warning'): string[] {
  return results.flatMap(result => [
    ...result.warnings.filter(warning => warning.severity === severity).map(warning =>
      `${relative(process.cwd(), result.source ?? '')}:${warning.line ?? 1}:${warning.column ?? 1} ${severity} ${warning.rule}: ${warning.text}`),
    ...(severity === 'error' ? result.invalidOptionWarnings.map(warning => warning.text) : []),
  ]);
}

async function runLint(): Promise<void> {
  if (stopping) return;
  if (linting) {
    rerunRequested = true;
    return;
  }
  linting = true;
  const inputs = serviceInputSnapshot(serviceName);
  const changed = [...new Set([...inputs.files.keys(), ...(validatedInputs?.files.keys() ?? [])])]
    .filter(file => inputs.files.get(file) !== validatedInputs?.files.get(file));
  const fullRun = !validatedInputs || changed.some(file => !file.endsWith('.css'));
  state.status = 'pending';
  state.diagnostics = [];
  persist();
  console.log(fullRun ? 'Stylelint: checking project CSS...' : `Stylelint: checking ${changed.length} changed files...`);

  try {
    const configuration = JSON.parse(await readFile('stylelint.config.json', 'utf8')) as stylelint.Config;
    const files = fullRun ? 'src/**/*.css' : changed.filter(file => inputs.files.has(file)).map(file => resolve(file));
    const checked = files.length > 0 ? await stylelint.lint({
      files,
      allowEmptyInput: true,
      config: configuration,
      configBasedir: process.cwd(),
    }) : undefined;
    const nextResults = fullRun ? new Map<string, stylelint.LintResult>() : new Map(fileResults);
    for (const file of changed) nextResults.delete(resolve(file));
    for (const result of checked?.results ?? []) {
      if (result.source) nextResults.set(resolve(result.source), result);
    }
    fileResults = nextResults;
    validatedInputs = inputs;
    const results = [...fileResults.values()];
    const errors = diagnostics(results, 'error');
    const warnings = diagnostics(results, 'warning');
    state.status = errors.length === 0 && !results.some(result => result.errored) ? 'ready' : 'degraded';
    state.validatedRevision = inputs.revision;
    state.diagnostics = errors.slice(0, maxDiagnostics);
    console.log(`Stylelint: ${state.status}${warnings.length > 0 ? ` (${warnings.length} warnings)` : ''}`);
    for (const diagnostic of state.diagnostics) console.error(diagnostic);
    for (const diagnostic of warnings.slice(0, maxDiagnostics)) console.warn(diagnostic);
  } catch (error: unknown) {
    validatedInputs = undefined;
    state.status = 'error';
    state.validatedRevision = inputs.revision;
    state.diagnostics = [error instanceof Error ? error.message : String(error)];
    console.error(`Stylelint: ${state.diagnostics[0]}`);
  } finally {
    linting = false;
    persist();
    if (!stopping && (rerunRequested || serviceInputRevision(serviceName) !== inputs.revision)) {
      rerunRequested = false;
      scheduleLint();
    }
  }
}

function scheduleLint(): void {
  if (stopping) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    void runLint();
  }, debounceMs);
}

const closeChecks = await watchServiceChecks(serviceName, () => {
  if (state.status !== 'pending' && state.validatedRevision !== serviceInputRevision(serviceName)) scheduleLint();
});
const watcher = chokidar.watch(['src', 'stylelint.config.json', 'package.json'], { ignoreInitial: true });
watcher.on('all', () => {
  if (state.validatedRevision !== serviceInputRevision(serviceName)) scheduleLint();
});
watcher.on('ready', () => void runLint());
watcher.on('error', (error: unknown) => {
  state.status = 'error';
  state.diagnostics = [error instanceof Error ? error.message : String(error)];
  persist();
});
const heartbeat = setInterval(() => {
  state.server.heartbeatAt = new Date().toISOString();
  persist();
}, heartbeatMs).unref();

async function stop(): Promise<void> {
  stopping = true;
  closeChecks();
  clearInterval(heartbeat);
  if (debounceTimer) clearTimeout(debounceTimer);
  await watcher.close();
  await writes;
  process.exit(0);
}
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
persist();