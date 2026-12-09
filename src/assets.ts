// Default wasm locations for the browser worker when running from source under Vite (this
// repo's demo and dev server). The package build swaps this module for build/assets.ts, which
// resolves the files that sit next to dist/worker.js.
import duckdbMvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import duckdbEhWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import jqWasm from 'jq-wasm/jq.wasm?url';

export interface WasmUrls { mvp: string; eh: string; jq: string }

export const defaultWasmUrls = (): WasmUrls => ({
  mvp: new URL(duckdbMvpWasm, self.location.href).href,
  eh: new URL(duckdbEhWasm, self.location.href).href,
  jq: new URL(jqWasm, self.location.href).href,
});
