// Wasm locations for the hosted playground (`npm run build:site`), swapped in for src/assets.ts
// by demo/vite.config.ts. DuckDB's wasm files (~34 and ~39 MB) are over the 25 MiB per-file limit
// of Workers static assets, so they load from jsDelivr, pinned to the installed version. jq.wasm
// is small and ships with the site.
import jqWasm from 'jq-wasm/jq.wasm?url';
import type { WasmUrls } from '../src/assets.ts';

declare const __DUCKDB_WASM_VERSION__: string;

const cdn = `https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@${__DUCKDB_WASM_VERSION__}/dist/`;

export const defaultWasmUrls = (): WasmUrls => ({
  mvp: `${cdn}duckdb-mvp.wasm`,
  eh: `${cdn}duckdb-eh.wasm`,
  jq: new URL(jqWasm, self.location.href).href,
});
