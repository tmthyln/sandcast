// Node entry: an in-process engine (no worker, so no timeout enforcement). Used by tests and
// for server-side use where the caller provides its own isolation.
import { createRequire } from 'node:module';
import path from 'node:path';
import * as duckdb from '@duckdb/duckdb-wasm/blocking';
import { loadJq } from 'jq-wasm';
import { Engine } from './engine.ts';
import type { Limits } from './types.ts';

export async function createNodeEngine(limits: Partial<Limits> = {}): Promise<Engine> {
  const require = createRequire(import.meta.url);
  const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));
  const db = await duckdb.createDuckDB(
    {
      mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: '' },
      eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: '' },
    },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate(() => {});
  return new Engine(db, await loadJq(), limits);
}

export * from './index.ts';
