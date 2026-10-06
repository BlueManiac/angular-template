import platformPlugin from '@analogjs/platform';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { agentDevServerControlPlugin } from './src/infrastructure/agent/dev-server/dev-server-control-plugin';
import { angularCompilationActivityPlugin } from './src/infrastructure/agent/dev-server/angular/angular-compilation-activity-plugin';
import { agentDevServerNitroDiagnostics } from './src/infrastructure/agent/dev-server/dev-server-state-nitro-diagnostics';
import { agentDevServerStatePlugin } from './src/infrastructure/agent/dev-server/dev-server-state-plugin';

export default defineConfig(({ command }) => {
  const devServerState = agentDevServerStatePlugin({ observeClientRuntime: command === 'serve' });
  return {
    plugins: [
      tailwindcss(),
      devServerState.plugin,
      angularCompilationActivityPlugin(devServerState.setCompilationPending),
      agentDevServerControlPlugin(),
      platformPlugin({
        ssr: true,
        prerender: { routes: [] },
        nitro: agentDevServerNitroDiagnostics(devServerState.serverDiagnostics),
      }),
    ],
    server: { port: 5173, strictPort: true },
  };
});