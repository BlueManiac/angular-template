import angularPlugin from '@analogjs/vite-plugin-angular';
import platformPlugin from '@analogjs/platform';
import nitroPlugin from '@analogjs/vite-plugin-nitro';
import postcssGlobalData from '@csstools/postcss-global-data';
import postcssCustomMedia from 'postcss-custom-media';
import { defineConfig } from 'vite';
import { angularCompilationActivityPlugin } from '@angular-template/watchtower/vite/angular';
import { agentDevServerNitroDiagnostics } from '@angular-template/watchtower/vite/nitro';
import { watchtowerServerPlugin } from '@angular-template/watchtower/vite/server';
import { watchtowerClientPlugin } from '@angular-template/watchtower/vite/client';
import { inputMatches, snapshotInputs, type InputDefinition } from '@angular-template/watchtower';

export const viteInputs: InputDefinition = {
  directories: ['src', 'public', 'packages/watchtower/plugins-vite'],
  files: [
    'index.html',
    'package.json',
    'packages/watchtower/package.json',
    'tsconfig.json',
    'tsconfig.app.json',
    'vite.config.ts',
    'packages/watchtower/core/input-revisions.ts',
    'packages/watchtower/core/service-storage.ts',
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
      }),
      angularPlugin(),
      nitroPlugin(agentDevServerNitroDiagnostics(devServerState.serverDiagnostics)),
    ],
    server: { port: 5173, strictPort: true, watch: { ignored: ['**/.agent/**', '**/.watchtower/**'] } },
  };
});