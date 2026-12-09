// Node entry (`sandcast/node`): an in-process engine (no worker, so no timeout enforcement).
// Used by tests and for server-side use where the caller provides its own isolation.
import { readFileSync } from 'node:fs';
import * as duckdb from '@duckdb/duckdb-wasm/blocking';
import { loadJq } from 'jq-wasm';
import { Engine } from './engine.ts';
import { wasmPaths } from './node-assets.ts';
import type { Limits } from './types.ts';

export async function createNodeEngine(limits: Partial<Limits> = {}): Promise<Engine> {
  const wasm = wasmPaths();
  const db = await duckdb.createDuckDB(
    {
      mvp: { mainModule: wasm.mvp, mainWorker: '' },
      eh: { mainModule: wasm.eh, mainWorker: '' },
    },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate(() => {});
  return new Engine(db, await loadJq({ wasmBinary: readFileSync(wasm.jq) }), limits);
}

export { Engine };
export * from './index.ts';
