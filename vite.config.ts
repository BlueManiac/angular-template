import platformPlugin from '@analogjs/platform';
import { defineConfig } from 'vite';
import { agentDevServerControlPlugin } from './src/infrastructure/agent/dev-server/dev-server-control-plugin';
import { agentDevServerNitroDiagnostics } from './src/infrastructure/agent/dev-server/dev-server-state-nitro-diagnostics';
import { agentDevServerStatePlugin } from './src/infrastructure/agent/dev-server/dev-server-state-plugin';

export default defineConfig(({ command }) => {
  const devServerState = agentDevServerStatePlugin({ observeClientRuntime: command === 'serve' });
  return {
    plugins: [
      devServerState.plugin,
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