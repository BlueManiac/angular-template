import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { serviceInputRevision, watchServiceChecks } from '../service-inputs';
import { serviceStateFile, type ServiceState } from '../service-state';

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
let generation = 0;
let cycleRevision = serviceInputRevision('typecheck');

function persist(): void {
  const stateFile = serviceStateFile('typecheck');
  const temporaryFile = `${stateFile}.${process.pid}.tmp`;
  state.updatedAt = new Date().toISOString();
  mkdirSync(resolve(stateFile, '..'), { recursive: true });
  writeFileSync(temporaryFile, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporaryFile, stateFile);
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
  cycleRevision = serviceInputRevision('typecheck');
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
  state.validatedRevision = cycleRevision;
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

let watchProgram = ts.createWatchProgram(host);
const closeChecks = await watchServiceChecks('typecheck', () => {
  if (state.validatedRevision !== serviceInputRevision('typecheck')) {
    watchProgram.close();
    watchProgram = ts.createWatchProgram(host);
  }
});
const stop = (): void => {
  closeChecks();
  clearInterval(heartbeat);
  watchProgram.close();
  process.exit(0);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
persist();