import platformPlugin from '@analogjs/platform';
import postcssGlobalData from '@csstools/postcss-global-data';
import postcssCustomMedia from 'postcss-custom-media';
import { defineConfig } from 'vite';
import { agentDevServerControlPlugin } from './src/infrastructure/agent/dev-server/dev-server-control-plugin';
import { angularCompilationActivityPlugin } from './src/infrastructure/agent/dev-server/angular/angular-compilation-activity-plugin';
import { agentDevServerNitroDiagnostics } from './src/infrastructure/agent/dev-server/dev-server-state-nitro-diagnostics';
import { agentDevServerStatePlugin } from './src/infrastructure/agent/dev-server/dev-server-state-plugin';

export default defineConfig(({ command }) => {
  const devServerState = agentDevServerStatePlugin({ observeClientRuntime: command === 'serve' });
  return {
    css: {
      postcss: {
        plugins: [
          postcssGlobalData({ files: ['./src/styles.css'] }),
          postcssCustomMedia(),
        ],
      },
    },
    plugins: [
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