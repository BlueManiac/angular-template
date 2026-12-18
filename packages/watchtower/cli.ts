#!/usr/bin/env bun
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureWatching, launchServices, stopWatching, watchServices } from './core/launcher.ts';
import { reportServices } from './core/service-health.ts';
import { runWatchtower } from './core/runner.ts';
import type { WatchtowerConfig } from './core/types.ts';

const cliFile = fileURLToPath(import.meta.url);

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args.shift() ?? 'watch';
  const json = args.includes('--json');
  if (json) {
    if (command !== 'status' && command !== 'check') throw new Error('--json is supported by status and check only');
    args.splice(args.indexOf('--json'), 1);
  }

  const configuration = await import(
    pathToFileURL(resolve('watchtower.config.ts')).href
  ) as { default: WatchtowerConfig };
  const config = configuration.default;
  const names = [
    ...config.plugins.map(plugin => plugin.name),
    ...(config.externalServices ?? []).map(service => service.name),
  ];
  const defaults = [
    ...config.plugins.map(plugin => plugin.name),
    ...(config.externalServices ?? []).filter(service => service.autoStart !== false).map(service => service.name),
  ];

  if (new Set(names).size !== names.length || names.some(name => !/^[a-z][a-z0-9-]*$/.test(name))) {
    throw new Error('Configured service names must be unique service identifiers');
  }

  if (args.some(name => !names.includes(name))) {
    throw new Error(`Unknown services: ${args.filter(name => !names.includes(name)).join(', ')}`);
  }

  if (command === 'status' || command === 'check') {
    const selected = args.length > 0 ? args : defaults;
    if (command === 'check') {
      await ensureWatching(selected, cliFile, names);
    }

    const revisions = new Map(
      [...config.plugins, ...(config.externalServices ?? [])].map(service => [
        service.name,
        () => service.snapshot(process.cwd()).revision,
      ]),
    );

    await reportServices(selected, revisions, json, config.statusReporters);
  } else if (command === 'stop') {
    if (args.length > 0) {
      throw new Error('stop shuts down all configured services');
    }

    await stopWatching(names);
  } else if (command === 'watch' || command === '_watch') {
    const plugins = args.length > 0
      ? config.plugins.filter(plugin => args.includes(plugin.name))
      : config.plugins;

    if (plugins.length === 0 || args.some(name => !plugins.some(plugin => plugin.name === name))) {
      throw new Error('watch accepts standalone plugin names only');
    }

    if (command === '_watch') await runWatchtower({ ...config, plugins });
    else await watchServices({ ...config, plugins });
  } else if (command === 'up' || command === 'start' || command === '_launch') {
    if (command === 'up' && args.length > 0) {
      throw new Error('up starts all configured services; use watch for individual plugins');
    }

    const selected = command !== 'up' && args.length > 0 ? args : defaults;

    await launchServices(config, selected, cliFile, command === 'up', command === '_launch');
  } else {
    throw new Error('Usage: watchtower <check|up|watch|status|stop> [service...] [--json]');
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});