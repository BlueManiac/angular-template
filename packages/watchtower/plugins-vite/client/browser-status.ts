import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { StatusReportContext } from '../../core/types.ts';

const heartbeatTimeoutMs = 45_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isProcessLive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function reportBrowserObservations({ root, services }: StatusReportContext): Promise<void> {
  const serverPid = services.find(service => service.name === 'vite-server')?.pid;
  const printClients = (count?: number) => {
    console.log(count === undefined ? 'browser client count unknown' : `${count} browser ${count === 1 ? 'client' : 'clients'} connected`);
  };
  const unknown = (count?: number) => {
    printClients(count);
    console.log('  UNKNOWN  no current page observed');
  };
  const state: unknown = await readFile(resolve(root, '.watchtower/vite-client/state.json'), 'utf8')
    .then((text): unknown => JSON.parse(text)).catch(() => undefined);
  const now = Date.now();
  const fresh = (timestamp: unknown): boolean => {
    if (typeof timestamp !== 'string') return false;
    const age = now - Date.parse(timestamp);
    return Number.isFinite(age) && age >= 0 && age <= heartbeatTimeoutMs;
  };
  if (!isRecord(state) || typeof state.generation !== 'string' || !isRecord(state.server)
    || typeof state.server.pid !== 'number' || !Number.isSafeInteger(state.server.pid) || state.server.pid <= 0
    || (serverPid !== undefined && state.server.pid !== serverPid)
    || !isProcessLive(state.server.pid) || !fresh(state.server.heartbeatAt) || !isRecord(state.clients)) {
    unknown();
    return;
  }

  const connectedClients = Object.values(state.clients).filter(client => isRecord(client) && fresh(client.lastSeenAt)).length;
  const observations: { route: string; observed: boolean; issues: { kind: string; message: string; stack?: string; count: number }[] }[] = [];
  for (const client of Object.values(state.clients)) {
    if (!isRecord(client) || !fresh(client.lastSeenAt)) continue;
    if (typeof client.route !== 'string' || !client.route) {
      unknown(connectedClients);
      return;
    }
    if (client.generation !== state.generation || client.coverage !== 'observed') {
      observations.push({ route: client.route, observed: false, issues: [] });
      continue;
    }
    if (!Array.isArray(client.issues)) {
      unknown(connectedClients);
      return;
    }
    const issues: typeof observations[number]['issues'] = [];
    for (const issue of client.issues) {
      if (!isRecord(issue) || !['browser-error', 'console-error', 'unhandled-rejection'].includes(String(issue.kind))
        || typeof issue.message !== 'string' || typeof issue.count !== 'number' || !Number.isSafeInteger(issue.count) || issue.count < 1
        || (issue.stack !== undefined && typeof issue.stack !== 'string')) {
        unknown(connectedClients);
        return;
      }
      issues.push({ kind: String(issue.kind), message: issue.message, count: issue.count, ...(typeof issue.stack === 'string' ? { stack: issue.stack } : {}) });
    }
    observations.push({ route: client.route, observed: true, issues });
  }
  if (observations.length === 0) {
    unknown(connectedClients);
    return;
  }
  printClients(connectedClients);
  for (const route of new Set(observations.map(client => client.route))) {
    const clients = observations.filter(client => client.route === route);
    const issues = clients.flatMap(client => client.issues);
    const status = issues.length > 0 ? 'ISSUES' : clients.every(client => client.observed) ? 'OK' : 'UNKNOWN';
    console.log(`  ${status.padEnd(8)} ${route}`);
    for (const issue of issues) {
      console.log(`    ${issue.kind}${issue.count > 1 ? ` (${issue.count} occurrences)` : ''}`);
      console.log(issue.message.split('\n').map(line => `    ${line}`).join('\n'));
      if (issue.stack) console.log(issue.stack.split('\n').map(line => `    ${line}`).join('\n'));
    }
  }
}