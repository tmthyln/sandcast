// Packaged replacement for src/node-assets.ts: the wasm files sit next to dist/node.js.
import { fileURLToPath } from 'node:url';
import type { WasmPaths } from '../src/node-assets.ts';

export type { WasmPaths };

export const wasmPaths = (): WasmPaths => ({
  mvp: fileURLToPath(new URL('./duckdb-mvp.wasm', import.meta.url)),
  eh: fileURLToPath(new URL('./duckdb-eh.wasm', import.meta.url)),
  jq: fileURLToPath(new URL('./jq.wasm', import.meta.url)),
});
