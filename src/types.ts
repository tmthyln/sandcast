/** The three program languages an agent can use. */
export type Lang = 'sql' | 'jq' | 'sh';

/** How a handle's data is primarily held. */
export type Kind = 'table' | 'json' | 'text';

/** Formats `export()` can return a handle in. */
export type ExportFormat = 'rows' | 'json' | 'csv' | 'text';

export type LoadFormat = 'auto' | 'csv' | 'tsv' | 'json' | 'jsonl' | 'text';

export interface LoadOptions {
  format?: LoadFormat;
}

export interface RunRequest {
  lang: Lang;
  program: string;
  /** jq only: the handle to feed as input. Omit to use `null` input (like `jq -n`). */
  input?: string;
  /** Name for the result handle. Defaults to r1, r2, ... */
  as?: string;
  /** jq only: CLI flags such as ["-r"] or ["--arg", "name", "value"]. */
  flags?: string[];
}

export interface Column {
  name: string;
  type: string;
}

export interface HandleInfo {
  name: string;
  kind: Kind;
  /** table: row count; json: number of top-level values (or array length); text: line count. */
  size: number;
  columns?: Column[];
  /** json: compact structural summary, e.g. `array[120] of {id: number, tags: array of string}` */
  shape?: string;
  source: string;
}

export interface RunOk {
  ok: true;
  handle: HandleInfo;
  /** Human/agent-readable preview, already truncated. */
  preview: string;
  truncated: boolean;
  /** Side effects worth telling the agent about, e.g. handles written by `> name` in a pipeline. */
  notes?: string[];
  ms: number;
}

export interface RunErr {
  ok: false;
  error: string;
  hint?: string;
}

export type RunResult = RunOk | RunErr;

export interface Limits {
  previewRows: number;
  previewChars: number;
  /** Max bytes of text a shell pipeline may produce. */
  maxTextBytes: number;
  /** DuckDB memory limit, e.g. '1GB'. */
  memoryLimit: string;
}

export const DEFAULT_LIMITS: Limits = {
  previewRows: 20,
  previewChars: 4000,
  maxTextBytes: 64 * 1024 * 1024,
  memoryLimit: '1GB',
};

/** An error whose message is meant to be shown to the agent verbatim. */
export class SandpipeError extends Error {
  constructor(message: string, public hint?: string) {
    super(message);
    this.name = 'SandpipeError';
  }
}
