import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  resolve: {
    alias: {
      '@rangefinder-dev/core/model': fileURLToPath(new URL('../core/src/model.ts', import.meta.url)),
    },
  },
  server: {
    proxy: {
      // The server refuses a write whose Origin host differs from its own Host (docs/moves.md,
      // "cross_site"). The browser is on this dev server's port, so the Origin is rewritten to the
      // API's address: the request is the same one the built app makes when the server serves it.
      '/api': {
        target: 'http://127.0.0.1:4400',
        // Host becomes the API's too, so that Origin and Host agree.
        changeOrigin: true,
        headers: { origin: 'http://127.0.0.1:4400' },
      },
    },
  },
  build: {
    outDir: 'dist',
    // Never folded into the stylesheet as data: addresses, which the server's Content-Security-Policy
    // (default-src 'self') would refuse: every font and image is a file served by the app itself.
    assetsInlineLimit: 0,
  },
});
