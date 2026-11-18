import angularPlugin from '@analogjs/vite-plugin-angular';
import platformPlugin from '@analogjs/platform';
import nitroPlugin from '@analogjs/vite-plugin-nitro';
import postcssGlobalData from '@csstools/postcss-global-data';
import postcssCustomMedia from 'postcss-custom-media';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { angularCompilationActivityPlugin } from '@angular-template/watchtower/vite/angular';
import { agentDevServerNitroDiagnostics } from '@angular-template/watchtower/vite/nitro';
import { watchtowerServerPlugin } from '@angular-template/watchtower/vite/server';
import { watchtowerClientPlugin } from '@angular-template/watchtower/vite/client';
import { inputMatches, snapshotInputs, type InputDefinition } from '@angular-template/watchtower';

export const viteInputs: InputDefinition = {
  directories: ['src', 'public'],
  files: [
    'index.html',
    'package.json',
    'tsconfig.json',
    'tsconfig.app.json',
    'vite.config.ts',
  ],
  accepts: file => file.startsWith('public/') || (
    !file.endsWith('.spec.ts') && (file.startsWith('src/') || file.endsWith('.ts'))
  ),
};

export const viteInputSnapshot = (root = process.cwd()) => snapshotInputs(viteInputs, root);

const outputDirectory = fileURLToPath(new URL('../../dist/web/', import.meta.url));

export default defineConfig(({ command }) => {
  const devServerState = watchtowerServerPlugin(viteInputSnapshot);
  const nitroOutputDirectory = `${outputDirectory}${command === 'serve' ? '.dev' : 'analog'}`;
  return {
    build: {
      outDir: `${outputDirectory}client`,
      emptyOutDir: true,
    },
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
      nitroPlugin({
        ...agentDevServerNitroDiagnostics(devServerState.serverDiagnostics),
        preset: 'bun',
        nodeModulesDirs: [fileURLToPath(new URL('./node_modules/', import.meta.url))],
        analog: { ssrBuildDir: `${outputDirectory}ssr` },
        buildDir: `${outputDirectory}${command === 'serve' ? '.nitro-dev' : '.nitro'}`,
        output: {
          dir: nitroOutputDirectory,
          serverDir: `${nitroOutputDirectory}/server`,
          publicDir: `${nitroOutputDirectory}/public`,
        },
      }),
    ],
    server: { port: 5173, strictPort: true, watch: { ignored: ['**/.agent/**', '**/.watchtower/**'] } },
  };
});