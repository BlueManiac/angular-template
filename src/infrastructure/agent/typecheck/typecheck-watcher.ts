import { resolve } from 'node:path';
import ts from 'typescript';
import { persistServiceState, type ServiceState } from '../service-state';

const maxDiagnostics = 10;
const heartbeatMs = 15_000;
const startingCompilationCodes = new Set([6031, 6032]);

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
  writes = writes.catch(() => undefined).then(() => persistServiceState('typecheck', state));
}

function formatDiagnostic(diagnostic: ts.Diagnostic): string {
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  if (!diagnostic.file || diagnostic.start === undefined) {
    return `TS${diagnostic.code}: ${message}`;
  }

  const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  return `${diagnostic.file.fileName}:${position.line + 1}:${position.character + 1} TS${diagnostic.code}: ${message}`;
}

function startCycle(): void {
  generation += 1;
  state.status = 'pending';
  state.diagnostics = [];
  console.log('Typecheck: checking...');
  persist();
}

function finishCycle(program: ts.BuilderProgram, cycleGeneration: number): void {
  const diagnostics = ts.getPreEmitDiagnostics(program.getProgram());
  if (cycleGeneration !== generation) {
    return;
  }

  state.status = diagnostics.length === 0 ? 'ready' : 'degraded';
  state.diagnostics = diagnostics.slice(0, maxDiagnostics).map(formatDiagnostic);
  if (diagnostics.length === 0) {
    console.log('Typecheck: ready');
  } else {
    console.error(`Typecheck: ${diagnostics.length} errors`);
    for (const diagnostic of state.diagnostics) {
      console.error(diagnostic);
    }
  }
  if (cycleGeneration === generation) {
    persist();
  }
}

const host = ts.createWatchCompilerHost(
  resolve('tsconfig.json'),
  { noEmit: true, pretty: false },
  ts.sys,
  ts.createSemanticDiagnosticsBuilderProgram,
  (diagnostic) => {
    state.status = 'error';
    state.diagnostics = [formatDiagnostic(diagnostic)];
    persist();
  },
  (diagnostic) => {
    if (startingCompilationCodes.has(diagnostic.code)) {
      startCycle();
    }
  },
);
host.afterProgramCreate = (program) => {
  const cycleGeneration = generation;
  finishCycle(program, cycleGeneration);
};

const heartbeat = setInterval(() => {
  state.server.heartbeatAt = new Date().toISOString();
  persist();
}, heartbeatMs).unref();

const watchProgram = ts.createWatchProgram(host);
const stop = () => {
  clearInterval(heartbeat);
  watchProgram.close();
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
persist();