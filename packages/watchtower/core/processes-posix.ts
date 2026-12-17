import { setTimeout } from 'node:timers/promises';
import { isProcessLive } from './process-liveness.ts';

function signal(pid: number, value: NodeJS.Signals): void {
  try {
    process.kill(pid, value);
  } catch (error: unknown) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ESRCH') throw error;
  }
}

function treeTarget(pid: number): number {
  return -pid;
}

export const posixProcesses = {
  treeTarget,
  treeLabel: 'groups',
  launcherSpawnOptions: { detached: true },
  serviceSpawnOptions: { detached: true, stdio: 'inherit' } as const,
  async stopTree(pid: number): Promise<void> {
    signal(treeTarget(pid), 'SIGTERM');
  },
  async stopRecorded(pids: ReadonlySet<number>, groups: ReadonlySet<number>): Promise<Set<number>> {
    const targets = [...pids, ...[...groups].map(treeTarget)];
    for (const group of groups) signal(treeTarget(group), 'SIGTERM');
    for (const pid of pids) signal(pid, 'SIGTERM');
    const started = Date.now();
    let forced = false;
    while (targets.some(isProcessLive)) {
      if (!forced && Date.now() - started >= 5000) {
        for (const target of targets.filter(isProcessLive)) signal(target, 'SIGKILL');
        forced = true;
      }
      if (Date.now() - started >= 10_000) throw new Error(`Timed out stopping Watchtower processes: ${targets.filter(isProcessLive).join(', ')}`);
      await setTimeout(10);
    }
    return new Set();
  },
};
