import platformPlugin from '@analogjs/platform';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [
    platformPlugin({
      ssr: true,
      prerender: { routes: [] },
    }),
  ],
  server: { port: 5173 },
});