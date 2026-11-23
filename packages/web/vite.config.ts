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
      '/api': 'http://127.0.0.1:4400',
    },
  },
  build: {
    outDir: 'dist',
    // Never folded into the stylesheet as data: addresses, which the server's Content-Security-Policy
    // (default-src 'self') would refuse: every font and image is a file served by the app itself.
    assetsInlineLimit: 0,
  },
});
