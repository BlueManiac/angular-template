import { execFile, type SpawnOptions } from 'node:child_process';
import { promisify } from 'node:util';
import { isProcessLive } from './process-liveness.ts';

const execute = promisify(execFile);

type ProcessObservation = { pid: number; recordedAt: number };

function validTimestamp(recordedAt: number): boolean {
  return Number.isSafeInteger(recordedAt) && recordedAt > 0 && recordedAt <= Date.now();
}

async function verifiedObservations(observations: readonly (ProcessObservation | undefined)[], stop: boolean): Promise<Set<number>> {
  const records = observations.flatMap((record, index) => record === undefined ? [] : [{ ...record, index }]);
  if (records.length === 0) return new Set();
  const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $records = ConvertFrom-Json '${JSON.stringify(records)}'
    foreach ($record in $records) {
      try { $owner = [Diagnostics.Process]::GetProcessById($record.pid) }
      catch [ArgumentException] { continue }
      try {
        # Keep a process handle open while taskkill runs so the PID cannot be recycled.
        try {
          $null = $owner.Handle
          if ($owner.HasExited) { continue }
          $started = $owner.StartTime.ToUniversalTime()
        } catch {
          if ($owner.HasExited) { continue }
          throw
        }
        $recorded = [DateTimeOffset]::FromUnixTimeMilliseconds($record.recordedAt).UtcDateTime
        if ($started -ge $recorded) { continue }
        if (${stop ? '$true' : '$false'}) {
          $ErrorActionPreference = 'Continue'
          $result = & taskkill.exe /PID $record.pid /T /F 2>&1
          $ErrorActionPreference = 'Stop'
          if ($LASTEXITCODE -ne 0 -and -not $owner.HasExited) { throw ($result -join " ") }
          if (-not $owner.WaitForExit(5000)) { throw "Timed out stopping Watchtower PID $($record.pid)" }
        }
        [Console]::WriteLine($record.index)
      } finally {
        $owner.Dispose()
      }
    }
    exit 0
  `], { windowsHide: true }).catch((error: unknown) => {
    if (error && typeof error === 'object' && 'stderr' in error && typeof error.stderr === 'string') {
      const details = error.stderr.trim() || ('code' in error ? `PowerShell exit code ${String(error.code)}` : 'PowerShell failed');
      throw new Error(`Could not ${stop ? 'stop' : 'verify'} recorded Watchtower processes: ${details}`, { cause: error });
    }
    throw error;
  });
  return new Set(stdout.trim().split(/\s+/).filter(Boolean).map(Number));
}

export async function verifyWindowsOwners(owners: readonly ({ pid: number; heartbeatAt?: string } | undefined)[]): Promise<(number | undefined)[]> {
  const observations = owners.map(owner => {
    const recordedAt = Date.parse(owner?.heartbeatAt ?? '');
    return owner && validTimestamp(recordedAt) ? { pid: owner.pid, recordedAt } : undefined;
  });
  let verified: Set<number>;
  if (process.versions.bun && observations.some(Boolean)) {
    const { verifyWindowsProcess } = await import('./processes-windows-native.ts');
    verified = new Set(observations.flatMap((record, index) =>
      record && verifyWindowsProcess(record.pid, record.recordedAt) ? [index] : []));
  } else {
    verified = await verifiedObservations(observations, false);
  }
  // Without a usable timestamp, keep treating a live PID as an owner rather than starting a duplicate.
  return owners.map((owner, index) =>
    observations[index] === undefined || verified.has(index) ? owner?.pid : undefined);
}

// Keep managed children attached to avoid consoles appearing for their descendants.
const serviceSpawnOptions: SpawnOptions = { detached: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };

export const windowsProcesses = {
  treeTarget: (pid: number) => pid,
  treeLabel: 'trees',
  launcherSpawnOptions: { detached: true, windowsHide: true },
  serviceSpawnOptions,
  async stopTree(pid: number): Promise<void> {
    if (!isProcessLive(pid)) return;
    try {
      await execute('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } catch (error: unknown) {
      if (isProcessLive(pid)) throw error;
    }
  },
  async stopRecorded(pids: ReadonlySet<number>, trees: ReadonlySet<number>, observations: readonly ProcessObservation[]): Promise<Set<number>> {
    const targets = new Set([...trees, ...pids]);
    const timestamps = new Map<number, number>();
    for (const { pid, recordedAt } of observations) {
      if (targets.has(pid) && validTimestamp(recordedAt)) {
        timestamps.set(pid, Math.max(recordedAt, timestamps.get(pid) ?? 0));
      }
    }
    const records = [...targets].flatMap(pid => {
      const recordedAt = timestamps.get(pid);
      return recordedAt === undefined ? [] : [{ pid, recordedAt }];
    });
    const verified = await verifiedObservations(records, true);
    const stopped = new Set(records.filter((_record, index) => verified.has(index)).map(record => record.pid));
    // A verified tree can also stop a registered service inside it.
    return new Set([...targets].filter(pid => !stopped.has(pid) && isProcessLive(pid)));
  },
};
