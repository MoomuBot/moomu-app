import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `npm run dev:site` serves the new site with hot reload and sends API, sign
// in and socket requests to the Worker on :8787 (`npm run dev`).
const worker = 'http://localhost:8787';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Moomu's built-in overlay designs. Overlays are not part of this site;
      // the Worker embeds the same files (workers/edge/src/lib.rs).
      '@widgets': fileURLToPath(new URL('../web/src/widgets', import.meta.url)),
    },
  },
  // Fixed file names: the Worker embeds these exact files (workers/edge/build.rs).
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
  server: {
    proxy: {
      '/v1': { target: worker, ws: true },
      '/auth': worker,
      '/overlay': worker,
    },
  },
});
