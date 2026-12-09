/// <reference lib="webworker" />
// Web Worker entry. Hosts the engine with synchronous DuckDB bindings and jq, so any program,
// including a runaway one, only ever blocks this worker. The client enforces timeouts by
// terminating the worker.
//
// Bundler note: this uses Vite's `?url` imports for the wasm assets, and the alias
// `sandpipe-duckdb-blocking` -> @duckdb/duckdb-wasm/dist/duckdb-browser-blocking.mjs (that file
// is not in the package's exports map). See demo/vite.config.ts.
import * as duckdb from 'sandpipe-duckdb-blocking';
import duckdbMvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import duckdbEhWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import { loadJq } from 'jq-wasm';
import jqWasm from 'jq-wasm/jq.wasm?url';
import { Engine } from './engine.ts';
import type { Limits } from './types.ts';

export type WorkerRequest =
  | { id: number; method: 'init'; args: [Partial<Limits>] }
  | { id: number; method: 'load' | 'run' | 'list' | 'describe' | 'drop' | 'export'; args: unknown[] };

export type WorkerResponse = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

declare const self: DedicatedWorkerGlobalScope;

let engine: Engine | undefined;

async function init(limits: Partial<Limits>): Promise<void> {
  const db = await duckdb.createDuckDB(
    {
      mvp: { mainModule: new URL(duckdbMvpWasm, self.location.href).href, mainWorker: '' },
      eh: { mainModule: new URL(duckdbEhWasm, self.location.href).href, mainWorker: '' },
    },
    new duckdb.VoidLogger(),
    duckdb.BROWSER_RUNTIME,
  );
  await db.instantiate(() => {});
  const jq = await loadJq({ wasmURL: new URL(jqWasm, self.location.href) });
  engine = new Engine(db, jq, limits);
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const { id, method, args } = ev.data;
  const reply = (r: { ok: true; value: unknown } | { ok: false; error: string }) => self.postMessage({ id, ...r } as WorkerResponse);
  try {
    if (method === 'init') {
      await init(args[0]);
      return reply({ ok: true, value: null });
    }
    if (!engine) throw new Error('sandpipe worker is not initialised');
    const fn = (engine as any)[method] as (...a: unknown[]) => unknown;
    reply({ ok: true, value: fn.apply(engine, args) });
  } catch (e) {
    reply({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
