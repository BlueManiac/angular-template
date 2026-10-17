export { defineConfig } from './core/types.ts';
export type { CheckContext, CheckResult, ExternalService, InputSnapshot, StatusReportContext, StatusReporter, WatchtowerConfig, WatchtowerPlugin } from './core/types.ts';
export { runWatchtower, startWatchtower } from './core/runner.ts';
export { inputMatches, snapshotInputs } from './core/input-revisions.ts';
export type { InputDefinition } from './core/input-revisions.ts';