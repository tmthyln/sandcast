import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const nm = (p: string) => fileURLToPath(new URL(`../node_modules/${p}`, import.meta.url));

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: {
      // The synchronous browser build isn't in @duckdb/duckdb-wasm's exports map.
      'sandpipe-duckdb-blocking': nm('@duckdb/duckdb-wasm/dist/duckdb-browser-blocking.mjs'),
    },
  },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm', 'jq-wasm'] },
  server: { port: 5199, fs: { allow: ['..'] } },
});
