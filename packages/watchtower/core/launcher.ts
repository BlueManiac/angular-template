import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, open, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { isProcessLive } from './process-liveness.ts';
import { posixProcesses } from './processes-posix.ts';
import { windowsProcesses } from './processes-windows.ts';
import { assertServicesAvailable, runWatchtower, serviceProcess, serviceProcessIds } from './runner.ts';
import type { WatchtowerConfig } from './types.ts';

const startupTimeoutMs = 30_000;
const processes = process.platform === 'win32' ? windowsProcesses : posixProcesses;
export const stopProcessTree = processes.stopTree;

function wait(): Promise<void> {
  return new Promise(resolveWait => setTimeout(resolveWait, 10));
}

async function missingServices(names: string[]): Promise<string[]> {
  const owners = await serviceProcessIds(names);
  return names.filter((_name, index) => owners[index] === undefined);
}

async function withStartupLock<Result>(start: (deadline: number) => Promise<Result>): Promise<Result> {
  const directory = resolve('.watchtower');
  await mkdir(directory, { recursive: true });
  const lockFile = resolve(directory, 'start.lock');
  const deadline = Date.now() + startupTimeoutMs;
  let lock: Awaited<ReturnType<typeof open>>;
  while (true) {
    try {
      lock = await open(lockFile, 'wx');
      await lock.writeFile(JSON.stringify({ pid: process.pid }));
      break;
    } catch (error: unknown) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST') throw error;
      const owner: unknown = await readFile(lockFile, 'utf8').then(text => JSON.parse(text) as unknown).catch(() => undefined);
      if (owner && typeof owner === 'object' && 'pid' in owner && typeof owner.pid === 'number' && Number.isInteger(owner.pid) && owner.pid > 0) {
        if (!isProcessLive(owner.pid)) await unlink(lockFile).catch(() => undefined);
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for Watchtower startup lock: ${lockFile}`, { cause: error });
      await wait();
    }
  }
  try {
    return await start(deadline);
  } finally {
    await lock.close();
    await unlink(lockFile);
  }
}

async function waitForServices(names: string[], deadline: number, failed: () => boolean): Promise<void> {
  while ((await missingServices(names)).length > 0) {
    if (failed() || Date.now() >= deadline) throw new Error('Watchtower services did not register before startup completed');
    await wait();
  }
}

export async function ensureWatching(names: string[], cliFile: string, allNames = names): Promise<void> {
  if ((await missingServices(names)).length === 0) return;
  await withStartupLock(async (deadline) => {
    const missing = await missingServices(names);
    if (missing.length === 0) return;
    const logFile = resolve('.watchtower/launcher.log');
    if ((await missingServices(allNames)).length === allNames.length) await writeFile(logFile, '');
    const output = openSync(logFile, 'a');
    const child = spawn(process.execPath, [cliFile, '_launch', ...missing], {
      ...processes.launcherSpawnOptions,
      stdio: ['ignore', output, output],
      env: {
        ...process.env,
        ...(process.env.FORCE_COLOR === undefined && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb'
          ? { FORCE_COLOR: '1' }
          : {}),
      },
    });
    closeSync(output);
    try {
      await new Promise<void>((resolveStarted, reject) => {
        child.once('spawn', resolveStarted);
        child.once('error', reject);
      });
      child.unref();
      try {
        await waitForServices(missing, deadline, () => child.exitCode !== null || child.signalCode !== null);
      } catch (error: unknown) {
        const diagnostics = await readFile(logFile, 'utf8');
        throw new Error(`Watchtower startup failed; ${logFile}\n${diagnostics.slice(-8000)}`, { cause: error });
      }
    } finally {
      child.unref();
    }
  });
}

export async function stopWatching(names: string[]): Promise<void> {
  await withStartupLock(async () => {
    const owners = await Promise.all(names.map(serviceProcess));
    const services = names.flatMap((name, index) => {
      const owner = owners[index];
      return owner === undefined ? [] : [{ name, ...owner }];
    });
    const pids = new Set(services.map(service => service.pid));
    const groups = new Set<number>();
    const launchers = new Set<number>();
    const observations = services.map(({ pid, heartbeatAt }) => ({ pid, recordedAt: Date.parse(heartbeatAt ?? '') }));
    const directory = resolve('.watchtower/launchers');
    const files = await readdir(directory).catch((error: unknown) => {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    });
    const registrations: string[] = [];
    for (const file of files) {
      if (!/^\d+\.json$/.test(file)) continue;
      const registration = resolve(directory, file);
      const saved: unknown = JSON.parse(await readFile(registration, 'utf8'));
      if (!saved || typeof saved !== 'object' || !('pid' in saved) || typeof saved.pid !== 'number'
        || saved.pid !== Number(file.slice(0, -5)) || saved.pid <= 1
        || !('root' in saved) || saved.root !== process.cwd()
        || !('groups' in saved) || !Array.isArray(saved.groups)
        || !saved.groups.every((group: unknown) => typeof group === 'number' && Number.isInteger(group) && group > 1)) {
        throw new Error(`Invalid launcher ownership: ${registration}`);
      }
      registrations.push(registration);
      const recordedAt = 'recordedAt' in saved && typeof saved.recordedAt === 'number' ? saved.recordedAt : NaN;
      if (isProcessLive(saved.pid)) {
        pids.add(saved.pid);
        launchers.add(saved.pid);
      }
      for (const pid of saved.groups as number[]) {
        if (isProcessLive(processes.treeTarget(pid))) groups.add(pid);
        observations.push({ pid, recordedAt });
      }
      observations.push({ pid: saved.pid, recordedAt });
    }
    if (pids.has(process.pid) || [...groups].some(pid => processes.treeTarget(pid) === process.pid)) {
      throw new Error('Refusing to stop the stop command itself');
    }
    const skipped = await processes.stopRecorded(pids, groups, observations);
    for (const pid of skipped) console.warn(`Watchtower: skipped PID ${pid}; could not verify it still belongs to Watchtower`);
    await Promise.all(registrations.map(file => unlink(file).catch((error: unknown) => {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error;
    })));
    const stoppedServices = services.filter(({ pid }) => !skipped.has(pid));
    const stoppedLaunchers = [...launchers].filter(pid => !skipped.has(pid));
    const stoppedGroups = [...groups].filter(pid => !skipped.has(pid));
    if (stoppedServices.length === 0 && stoppedLaunchers.length === 0 && stoppedGroups.length === 0) {
      if (pids.size === 0 && groups.size === 0) {
        console.log('Watchtower: nothing to stop; no configured services or launchers are running');
      }
    } else {
      for (const { name, pid } of stoppedServices) console.log(`Watchtower: stopped ${name} (PID ${pid})`);
      if (stoppedLaunchers.length > 0) console.log(`Watchtower: stopped launchers (PIDs ${stoppedLaunchers.join(', ')})`);
      if (stoppedServices.length === 0 && stoppedGroups.length > 0) {
        console.log(`Watchtower: stopped remaining service process ${processes.treeLabel} (${stoppedGroups.join(', ')})`);
      }
    }
  });
}

function spawnServices(config: WatchtowerConfig, selected: string[], cliFile: string, isStopping: () => boolean) {
  const pluginNames = config.plugins.filter(plugin => selected.includes(plugin.name)).map(plugin => plugin.name);
  const commands = [
    ...(config.externalServices ?? []).filter(service => selected.includes(service.name)).map(service => ({ name: service.name, command: service.command })),
    ...(pluginNames.length > 0 ? [{ name: 'watchtower', command: ['bun', cliFile, '_watch', ...pluginNames] }] : []),
  ];
  if (commands.some(service => service.command.length === 0)) throw new Error('External services need a command');
  return commands.map(service => {
    const [executable, ...parameters] = service.command;
    const child = spawn(executable === 'bun' ? process.execPath : executable!, parameters, processes.serviceSpawnOptions);
    child.stdout?.pipe(process.stdout, { end: false });
    child.stderr?.pipe(process.stderr, { end: false });
    let finished = false;
    const exited = new Promise<void>(resolveExit => {
      child.once('error', error => {
        finished = true;
        console.error(`${service.name}: ${error.message}`);
        process.exitCode = 1;
        resolveExit();
      });
      child.once('exit', code => {
        finished = true;
        if (code && !isStopping()) process.exitCode = code;
        resolveExit();
      });
    });
    return { child, exited, isFinished: () => finished };
  });
}

async function followServices(names: string[], cliFile: string, stopNames: string[]): Promise<void> {
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const missing = await missingServices(names);
    const reused = names.filter(name => !missing.includes(name));
    if (reused.length > 0) console.log(`Watchtower: reusing ${reused.join(', ')}`);
    await ensureWatching(names, cliFile, stopNames);
    await mkdir('.watchtower', { recursive: true });
    const log = await open(resolve('.watchtower/launcher.log'), 'a+');
    try {
      let position = Math.max(0, (await log.stat()).size - 16_384);
      let decoder = new StringDecoder('utf8');
      const buffer = Buffer.alloc(16_384);
      console.log('Watchtower: following service output; Ctrl+C stops all configured services');
      while (!stopping) {
        const size = (await log.stat()).size;
        if (size < position) {
          position = 0;
          decoder = new StringDecoder('utf8');
        }
        while (position < size) {
          const { bytesRead } = await log.read(buffer, 0, Math.min(buffer.length, size - position), position);
          if (bytesRead === 0) break;
          process.stdout.write(decoder.write(buffer.subarray(0, bytesRead)));
          position += bytesRead;
        }
        if ((await Promise.all(names.map(serviceProcess))).every(owner => owner === undefined)) break;
        await new Promise(resolveWait => setTimeout(resolveWait, 100));
      }
      process.stdout.write(decoder.end());
    } finally {
      await log.close();
    }
  } catch (error: unknown) {
    if (!stopping) throw error;
  } finally {
    try {
      if (stopping) await stopWatching(stopNames);
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}

export async function launchServices(config: WatchtowerConfig, selected: string[], cliFile: string, reuseLive = false, lockHeld = false): Promise<void> {
  if (reuseLive) {
    await followServices(selected, cliFile, [
      ...config.plugins.map(plugin => plugin.name),
      ...(config.externalServices ?? []).map(service => service.name),
    ]);
    return;
  }
  let children: ReturnType<typeof spawnServices> = [];
  const registration = resolve('.watchtower/launchers', `${process.pid}.json`);
  let registered = false;
  const register = async () => {
    if (children.length === 0) return;
    const ownership = {
      pid: process.pid, root: process.cwd(), recordedAt: Date.now(),
      groups: children.flatMap(({ child }) => child.pid && child.exitCode === null && child.signalCode === null ? [child.pid] : []),
    };
    await mkdir(resolve(registration, '..'), { recursive: true });
    await writeFile(registration, JSON.stringify(ownership));
    registered = true;
  };
  let stopping: Promise<void> | undefined;
  const stop = () => {
    if (stopping) return;
    stopping = Promise.all(children.map(async ({ child }) => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      try {
        await stopProcessTree(child.pid);
      } catch (error: unknown) {
        console.error(error);
        process.exitCode = 1;
      }
    })).then(() => undefined);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const start = async () => {
      await assertServicesAvailable(selected);
      if (!stopping) children = spawnServices(config, selected, cliFile, () => stopping !== undefined);
      await register();
    };
    if (lockHeld) {
      await start();
    } else {
      await withStartupLock(async deadline => {
        await start();
        await waitForServices(selected, deadline, () => stopping !== undefined || children.some(child => child.isFinished()));
      });
    }
    await Promise.all(children.map(child => child.exited));
  } catch (error: unknown) {
    const interrupted = stopping;
    stop();
    await Promise.all(children.map(child => child.exited));
    if (!interrupted) throw error;
  } finally {
    await stopping;
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    if (registered) await unlink(registration).catch((error: unknown) => {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error;
    });
  }
}

export async function watchServices(config: WatchtowerConfig): Promise<void> {
  let failure: unknown;
  let failed = false;
  let started: Promise<void> | undefined;
  await withStartupLock(async deadline => {
    started = runWatchtower(config).catch((error: unknown) => {
      failed = true;
      failure = error;
    });
    try {
      await waitForServices(config.plugins.map(plugin => plugin.name), deadline, () => failed);
    } catch (error: unknown) {
      if (failed) throw failure;
      throw error;
    }
  });
  await started;
  if (failed) throw failure;
}