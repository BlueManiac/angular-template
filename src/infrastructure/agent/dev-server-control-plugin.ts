import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

type RestartControlRuntime = {
  restarting: boolean;
  writes: Promise<void>;
};

type AgentProcess = typeof globalThis & {
  __agentDevRestartControlRuntime?: RestartControlRuntime;
};

const maxHistoryEntries = 30;
const restartEndpoint = '/__agent/restart';

type RestartLogEntry = {
  timestamp: string;
  action: 'restart-completed' | 'restart-failed' | 'restart-requested';
  reason?: string;
};

function isLoopbackAddress(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function agentDevServerControlPlugin(): Plugin {
  const controlDirectory = resolve('.agent/dev-server-control');
  const historyFile = resolve(controlDirectory, 'history.jsonl');
  const agentProcess = globalThis as AgentProcess;
  const runtime = agentProcess.__agentDevRestartControlRuntime ?? { restarting: false, writes: Promise.resolve() };
  agentProcess.__agentDevRestartControlRuntime = runtime;
  runtime.writes ??= Promise.resolve();

  function record(entry: Omit<RestartLogEntry, 'timestamp'>): Promise<void> {
    const snapshot = `${JSON.stringify({ ...entry, timestamp: new Date().toISOString() })}\n`;
    runtime.writes = runtime.writes
      .catch(() => undefined)
      .then(async () => {
        const existingHistory = await readFile(historyFile, 'utf8').catch(() => '');
        const entries = `${existingHistory}${snapshot}`.trimEnd().split('\n').slice(-maxHistoryEntries);
        const temporaryFile = `${historyFile}.${process.pid}.tmp`;
        await writeFile(temporaryFile, `${entries.join('\n')}\n`);
        await rename(temporaryFile, historyFile);
      });
    return runtime.writes;
  }

  return {
    name: 'agent-dev-server-control',
    apply: 'serve',
    async configureServer(server) {
      await mkdir(controlDirectory, { recursive: true });
      server.middlewares.use(restartEndpoint, (request, response) => {
        if (request.method !== 'POST') {
          response.statusCode = 405;
          response.setHeader('Allow', 'POST');
          response.end();
          return;
        }

        if (!isLoopbackAddress(request.socket.remoteAddress)) {
          response.statusCode = 403;
          response.end();
          return;
        }

        if (runtime.restarting) {
          response.statusCode = 409;
          response.end();
          return;
        }

        runtime.restarting = true;
        void (async () => {
          try {
            await record({ action: 'restart-requested' });
            response.statusCode = 202;
            response.setHeader('Content-Type', 'application/json');
            response.end('{"status":"restarting"}');
            await server.restart();
            await record({ action: 'restart-completed' });
          } catch (error) {
            await record({ action: 'restart-failed', reason: error instanceof Error ? error.message : String(error) });
            if (!response.writableEnded) {
              response.statusCode = 500;
              response.end();
            }
          } finally {
            runtime.restarting = false;
          }
        })();
      });
    },
  };
}
