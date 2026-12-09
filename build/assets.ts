// Packaged replacement for src/assets.ts. The wasm files are copied next to dist/worker.js.
// Keep each `new URL('./…', import.meta.url)` literal: Vite and webpack detect this exact
// pattern and emit the files as assets when an app bundles the package.
import type { WasmUrls } from '../src/assets.ts';

export type { WasmUrls };

export const defaultWasmUrls = (): WasmUrls => ({
  mvp: new URL('./duckdb-mvp.wasm', import.meta.url).href,
  eh: new URL('./duckdb-eh.wasm', import.meta.url).href,
  jq: new URL('./jq.wasm', import.meta.url).href,
});
