import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `npm run dev:site` serves the new site with hot reload and sends API, sign
// in and socket requests to the Worker on :8787 (`npm run dev`).
const worker = 'http://localhost:8787';

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'shared-interface-fonts',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === '/fonts/inter-latin-wght.woff2' || req.url === '/fonts/geist-mono-wght.woff2') {
          res.setHeader('Content-Type', 'font/woff2');
          res.end(readFileSync(new URL('../workers/edge/static' + req.url, import.meta.url)));
          return;
        }
        next();
      });
    },
  }],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // Moomu's built-in overlay designs. Overlays are not part of this site;
      // the Worker embeds the same files (workers/edge/src/lib.rs).
      '@widgets': fileURLToPath(new URL('../widgets', import.meta.url)),
    },
  },
  // Every module, including the shared entry, has one canonical, immutable URL.
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    sourcemap: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/chunks/app-[hash].js',
        chunkFileNames: 'assets/chunks/[name]-[hash].js',
        assetFileNames: (asset) => asset.names.some(n => n.endsWith('.css')) ? 'assets/index.css' : 'assets/[name][extname]',
      },
    },
  },
  // In production the Worker already serves these fonts to the overlay.
  server: {
    proxy: {
      '/v1': { target: worker, ws: true },
      '/auth': worker,
      '/overlay': worker,
    },
  },
});
