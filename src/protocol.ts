// Messages between the main-thread client and the worker.
import type { Limits } from './types.ts';

export interface WorkerInit {
  limits: Partial<Limits>;
  /** Directory URL holding duckdb-mvp.wasm, duckdb-eh.wasm and jq.wasm. Omit to use the defaults. */
  assetBaseUrl?: string;
}

export type WorkerRequest =
  | { id: number; method: 'init'; args: [WorkerInit] }
  | { id: number; method: 'load' | 'run' | 'list' | 'describe' | 'drop' | 'export'; args: unknown[] };

export type WorkerResponse = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };
