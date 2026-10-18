import console from 'node:console';
import { resolve } from 'node:path';
import process from 'node:process';
import { createServer } from 'vite';
import { snapshotInputs, inputMatches } from '../index.ts';
import { watchServiceChecks } from '../core/input-revisions.ts';
import { watchtowerServerPlugin } from '../plugins-vite/server/vite-server-plugin.ts';

const inputs = { directories: ['src'], files: ['tsconfig.json'], accepts: file => /\.(ts|css)$/.test(file) };
const snapshot = () => snapshotInputs(inputs);
const adapter = watchtowerServerPlugin(snapshot);
const server = await createServer({
  configFile: false,
  plugins: [adapter.plugin],
  server: { host: 'localhost', port: 0, watch: { ignored: ['**/.watchtower/**'] } },
});
let compiling;
let closing = false;

// Vanilla Vite has no whole-program compiler. Exercise the adapter's compilation
// contract with real transforms of this tiny project's modules, including unrequested ones.
function compile() {
  compiling ??= (async () => {
    let revision;
    do {
      const current = snapshot();
      revision = current.revision;
      adapter.setCompilationPending(true);
      adapter.serverDiagnostics.clearServerDiagnostics();
      server.moduleGraph.invalidateAll();
      for (const file of current.files.keys()) {
        if (!file.startsWith('src/') || file.endsWith('.spec.ts') || !file.endsWith('.ts')) continue;
        try {
          await server.transformRequest(`/${file}`);
        } catch (error) {
          adapter.serverDiagnostics.recordServerDiagnostic({
            source: 'stress-project', file: resolve(file), message: error.message, diagnosticCount: 1,
          });
        }
      }
      adapter.setCompilationPending(false);
    } while (!closing && snapshot().revision !== revision);
  })().finally(() => { compiling = undefined; });
  return compiling;
}

function changed(file) {
  if (inputMatches(inputs, file.replace(`${process.cwd()}/`, ''))) void compile().catch(fail);
}
function fail(error) {
  console.error(error);
  process.exitCode = 1;
  void close();
}
const closeChecks = await watchServiceChecks('vite', compile);
server.watcher.on('all', (_event, file) => changed(file));
async function close() {
  if (closing) return;
  closing = true;
  closeChecks();
  await compiling;
  await server.close();
}
process.once('SIGINT', () => { void close().catch(console.error); });
process.once('SIGTERM', () => { void close().catch(console.error); });
await server.listen();
await compile();
