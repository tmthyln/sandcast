import { defineConfig, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const nm = (p: string) => fileURLToPath(new URL(`../node_modules/${p}`, import.meta.url));
const srcAssets = fileURLToPath(new URL('../src/assets.ts', import.meta.url));
const siteAssets = fileURLToPath(new URL('./site-assets.ts', import.meta.url));
const duckdbVersion: string = JSON.parse(readFileSync(nm('@duckdb/duckdb-wasm/package.json'), 'utf8')).version;

// Production builds (the hosted playground) load DuckDB's wasm from a CDN; see site-assets.ts.
const siteWasmUrls = (): Plugin => ({
  name: 'sandcast-site-wasm-urls',
  apply: 'build',
  enforce: 'pre',
  async resolveId(source, importer, options) {
    if (!source.endsWith('assets.ts')) return null;
    const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
    return resolved?.id === srcAssets ? siteAssets : null;
  },
});

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: {
      // The synchronous browser build isn't in @duckdb/duckdb-wasm's exports map.
      'sandcast-duckdb-blocking': nm('@duckdb/duckdb-wasm/dist/duckdb-browser-blocking.mjs'),
    },
  },
  define: { __DUCKDB_WASM_VERSION__: JSON.stringify(duckdbVersion) },
  plugins: [siteWasmUrls()],
  worker: { format: 'es', plugins: () => [siteWasmUrls()] },
  optimizeDeps: { exclude: ['@duckdb/duckdb-wasm', 'jq-wasm'] },
  build: {
    outDir: '../site',
    emptyOutDir: true,
    // Two pages: the landing page at / and the playground at /playground/.
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        playground: fileURLToPath(new URL('./playground/index.html', import.meta.url)),
      },
    },
  },
  server: { port: 5199, fs: { allow: ['..'] } },
});
