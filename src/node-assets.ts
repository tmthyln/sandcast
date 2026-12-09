// Wasm file paths for the Node engine when running from source: taken from the installed
// dependencies. The package build swaps this module for build/node-assets.ts, which uses the
// copies bundled in dist/.
import { createRequire } from 'node:module';
import path from 'node:path';

export interface WasmPaths { mvp: string; eh: string; jq: string }

export function wasmPaths(): WasmPaths {
  const require = createRequire(import.meta.url);
  const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));
  return {
    mvp: path.join(dist, 'duckdb-mvp.wasm'),
    eh: path.join(dist, 'duckdb-eh.wasm'),
    jq: require.resolve('jq-wasm/jq.wasm'),
  };
}
