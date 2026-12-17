import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchServiceChecks } from '../../core/input-revisions';
import { angularCompilationActivityPlugin } from '../angular/angular-compilation-activity-plugin';
import { agentDevLogger, watchtowerServerPlugin } from './vite-server-plugin';

vi.mock('../../core/input-revisions', () => ({
  watchServiceChecks: vi.fn().mockResolvedValue(() => undefined),
}));

const serviceInputRevision = vi.fn(() => 'revision-0');
const snapshot = () => ({ revision: serviceInputRevision(), files: new Map<string, string>() });

vi.mock('node:fs/promises', () => {
  const filesystem = {
    mkdir: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue(''),
    rename: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
  };
  return { ...filesystem, default: filesystem };
});

vi.mock('vite', () => ({
  createLogger: () => ({ error: vi.fn() }),
}));

async function expectState(status: string, diagnostics: unknown[]): Promise<void> {
  await vi.waitFor(() => {
    const snapshot: unknown = JSON.parse(String(vi.mocked(writeFile).mock.lastCall?.[1]));
    expect(snapshot).toMatchObject({ status, diagnostics });
  });
}

describe('background Angular compilation status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(serviceInputRevision).mockReturnValue('revision-0');
    vi.stubGlobal('__agentDevStateRuntime', undefined);
    vi.stubGlobal('__agentDevRecordViteDiagnostic', undefined);
    vi.stubGlobal('__agentDevRecordViteDiagnosticMessage', undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('records a failed compilation and recovers after a successful retry', async () => {
    const service = watchtowerServerPlugin(snapshot);
    expect(service.plugin.name).toBe('vite');
    const error = Object.assign(new Error('Background compilation failed'), {
      id: resolve('tsconfig.json'),
      plugin: '@analogjs/vite-plugin-angular:watch',
    });

    service.setCompilationPending(true);
    agentDevLogger().error('Watch compilation failed', { error });
    service.setCompilationPending(false);

    await expectState('degraded', [expect.objectContaining({
      kind: 'compilation-error',
      source: '@analogjs/vite-plugin-angular:watch',
      message: error.message,
    })]);

    service.setCompilationPending(true);
    await expectState('pending', []);
    service.setCompilationPending(false);
    await expectState('ready', []);
    expect(vi.mocked(writeFile).mock.calls.every(([file]) => String(file).replaceAll('\\', '/').includes('.watchtower/vite/'))).toBe(true);
  });

  it('preserves unrelated diagnostics when a new compilation starts', async () => {
    const service = watchtowerServerPlugin(snapshot);
    const error = Object.assign(new Error('Unrelated compilation failed'), {
      id: resolve('src/main.ts'),
      plugin: 'another-plugin',
    });

    agentDevLogger().error(error.message, { error });
    service.setCompilationPending(true);
    service.setCompilationPending(false);

    await expectState('degraded', [expect.objectContaining({ source: 'another-plugin' })]);
  });

  it('does not acknowledge edits arriving during an active compilation', async () => {
    const service = watchtowerServerPlugin(snapshot);
    service.setCompilationPending(true);
    vi.mocked(serviceInputRevision).mockReturnValue('revision-1');
    service.setCompilationPending(true);
    service.setCompilationPending(false);

    await expectState('ready', []);
    expect(JSON.parse(String(vi.mocked(writeFile).mock.lastCall?.[1]))).toMatchObject({ validatedRevision: 'revision-0' });
  });

  it('does not erase an error on a repeated pending notification', async () => {
    const service = watchtowerServerPlugin(snapshot);
    service.setCompilationPending(true);
    const error = Object.assign(new Error('Background failure'), {
      id: resolve('tsconfig.json'),
      plugin: '@analogjs/vite-plugin-angular:watch',
    });
    agentDevLogger().error(error.message, { error });
    service.setCompilationPending(true);
    service.setCompilationPending(false);
    await expectState('degraded', [expect.objectContaining({ message: error.message })]);
  });

  it('requests a fresh compilation for edits arriving during the previous cycle', async () => {
    const onActivity = vi.fn();
    const requestCompilation = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('__agentAngularRequestCompilation', requestCompilation);
    vi.stubGlobal('__agentAngularCompilationActivity', undefined);
    const plugin = angularCompilationActivityPlugin(onActivity, serviceInputRevision);
    if (typeof plugin.configResolved !== 'function' || typeof plugin.configureServer !== 'function') {
      throw new Error('Expected compilation activity hooks');
    }
    plugin.configResolved.call({} as never, {} as never);
    await plugin.configureServer.call({} as never, {} as never);
    const runtime = globalThis as typeof globalThis & { __agentAngularCompilationActivity?: (pending: boolean) => void };
    runtime.__agentAngularCompilationActivity?.(true);
    vi.mocked(serviceInputRevision).mockReturnValue('revision-1');
    runtime.__agentAngularCompilationActivity?.(true);
    runtime.__agentAngularCompilationActivity?.(false);
    const check = vi.mocked(watchServiceChecks).mock.lastCall?.[1];
    expect(watchServiceChecks).toHaveBeenCalledWith('vite', expect.any(Function));
    expect(check).toBeDefined();
    await check?.();
    expect(requestCompilation).toHaveBeenCalledOnce();
  });
});