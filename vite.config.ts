import platformPlugin from '@analogjs/platform';
import postcssGlobalData from '@csstools/postcss-global-data';
import postcssCustomMedia from 'postcss-custom-media';
import { defineConfig } from 'vite';
import { angularCompilationActivityPlugin } from './watchtower/plugins-vite/angular/angular-compilation-activity-plugin';
import { agentDevServerNitroDiagnostics } from './watchtower/plugins-vite/server/nitro-diagnostics';
import { watchtowerServerPlugin } from './watchtower/plugins-vite/server/vite-server-plugin';
import { watchtowerClientPlugin } from './watchtower/plugins-vite/client/vite-client-plugin';
import { inputMatches, snapshotInputs, type InputDefinition } from './watchtower/core/input-revisions';

export const viteInputs: InputDefinition = {
  directories: ['src', 'public', 'watchtower/plugins-vite'],
  files: [
    'index.html',
    'package.json',
    'tsconfig.json',
    'tsconfig.app.json',
    'vite.config.ts',
    'watchtower/core/input-revisions.ts',
    'watchtower/core/service-storage.ts',
  ],
  accepts: file => file.startsWith('public/') || (
    !file.endsWith('.spec.ts') && (file.startsWith('src/') || file.endsWith('.ts'))
  ),
};

export const viteInputSnapshot = (root = process.cwd()) => snapshotInputs(viteInputs, root);

export default defineConfig(({ command }) => {
  const devServerState = watchtowerServerPlugin(viteInputSnapshot);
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
      ...(command === 'serve' ? [watchtowerClientPlugin(file => inputMatches(viteInputs, file))] : []),
      angularCompilationActivityPlugin(devServerState.setCompilationPending, () => viteInputSnapshot().revision),
      platformPlugin({
        ssr: true,
        prerender: { routes: [] },
        nitro: agentDevServerNitroDiagnostics(devServerState.serverDiagnostics),
      }),
    ],
    server: { port: 5173, strictPort: true, watch: { ignored: ['**/.agent/**', '**/.watchtower/**'] } },
  };
});