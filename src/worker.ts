/// <reference lib="webworker" />
// Web Worker entry. Hosts the engine with synchronous DuckDB bindings and jq, so any program,
// including a runaway one, only ever blocks this worker. The client enforces timeouts by
// terminating the worker.
//
// Wasm locations come from the client (`assetBaseUrl`) or from ./assets.ts, which the package
// build replaces so the files resolve next to dist/worker.js.
import * as duckdb from 'sandpipe-duckdb-blocking';
import { loadJq } from 'jq-wasm';
import { defaultWasmUrls, type WasmUrls } from './assets.ts';
import { Engine } from './engine.ts';
import type { WorkerInit, WorkerRequest, WorkerResponse } from './protocol.ts';

declare const self: DedicatedWorkerGlobalScope;

let engine: Engine | undefined;

function wasmUrls(base: string | undefined): WasmUrls {
  if (!base) return defaultWasmUrls();
  const at = (f: string) => new URL(f, base).href;
  return { mvp: at('duckdb-mvp.wasm'), eh: at('duckdb-eh.wasm'), jq: at('jq.wasm') };
}

async function init({ limits, assetBaseUrl }: WorkerInit): Promise<void> {
  const wasm = wasmUrls(assetBaseUrl);
  const db = await duckdb.createDuckDB(
    {
      mvp: { mainModule: wasm.mvp, mainWorker: '' },
      eh: { mainModule: wasm.eh, mainWorker: '' },
    },
    new duckdb.VoidLogger(),
    duckdb.BROWSER_RUNTIME,
  );
  await db.instantiate(() => {});
  const jq = await loadJq({ wasmURL: wasm.jq });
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
