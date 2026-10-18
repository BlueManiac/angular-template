import type { snapshotInputs } from './input-revisions.ts';

export type InputSnapshot = ReturnType<typeof snapshotInputs>;

export type CheckContext = {
  root: string;
  inputs: InputSnapshot;
  changedFiles: string[];
  initial: boolean;
};

export type CheckResult = {
  diagnostics: string[];
  summary?: string;
  warnings?: string[];
  status?: 'ready' | 'degraded' | 'error';
};

export type WatchtowerPlugin = {
  name: string;
  accepts?: (file: string) => boolean;
  snapshot: (root: string) => InputSnapshot;
  check: (context: CheckContext) => CheckResult | Promise<CheckResult>;
  dispose?: () => void | Promise<void>;
};

export type ExternalService = {
  name: string;
  command: string[];
  snapshot: (root: string) => InputSnapshot;
  autoStart?: boolean;
};

export type StatusReportContext = {
  root: string;
  services: readonly { name: string; pid?: number }[];
};

export type StatusReporter = (context: StatusReportContext) => void | Promise<void>;

export type WatchtowerConfig = {
  root?: string;
  plugins: WatchtowerPlugin[];
  externalServices?: ExternalService[];
  statusReporters?: StatusReporter[];
  debounceMs?: number;
  heartbeatMs?: number;
  ignore?: string[];
};

export function defineConfig(config: WatchtowerConfig): WatchtowerConfig {
  return config;
}