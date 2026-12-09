// DuckDB (WASM, synchronous bindings) wrapper: lockdown, ingestion and query validation.
import {
  Bool, Field, Float64, Int32, List, Struct, Table, Utf8, tableToIPC, vectorFromArray, type DataType, type Vector,
} from 'apache-arrow';
import type { DuckDBBindings, DuckDBConnection } from '@duckdb/duckdb-wasm/blocking';
import { SandcastError, type Column, type Limits } from './types.ts';
import { arrowToRows } from './values.ts';

/** The only directory DuckDB may read from once locked; it holds data we registered ourselves. */
export const DATA_DIR = '/sp/';

const TOKEN = { IDENTIFIER: 0, STRING: 2, OPERATOR: 3, KEYWORD: 4, COMMENT: 5 } as const;

const QUERY_STARTS = new Set(['select', 'with', 'from', 'values', 'table', 'pivot', 'unpivot', '(']);

/**
 * Read-only inspection statements. DuckDB only accepts them as a subquery (`FROM (DESCRIBE x)`),
 * and its parser rejects anything but a table name or a query inside them.
 */
const INSPECT_STARTS = new Set(['describe', 'summarize', 'show']);
/** Catalog listings: these would expose internal tables and miss handles not yet in DuckDB. */
const CATALOG_LISTINGS = new Set(['tables', 'all', 'databases', 'schemas']);

export const quoteIdent = (name: string) => '"' + name.replace(/"/g, '""') + '"';

export class Sql {
  private conn: DuckDBConnection;
  private fileSeq = 0;

  constructor(private db: DuckDBBindings, limits: Limits) {
    this.db.open({ query: { castDecimalToDouble: true } });
    this.conn = this.db.connect();
    // Lock the database down before any agent-supplied SQL runs. After `lock_configuration`
    // none of these can be changed again from SQL.
    for (const stmt of [
      `SET allowed_directories=['${DATA_DIR}']`,
      `SET enable_external_access=false`,
      `SET autoinstall_known_extensions=false`,
      `SET autoload_known_extensions=false`,
      `SET memory_limit='${limits.memoryLimit.replace(/'/g, '')}'`,
      `SET threads=1`,
      `SET lock_configuration=true`,
    ]) this.conn.query(stmt);
  }

  private q(sql: string): Table {
    try {
      return this.conn.query(sql);
    } catch (e) {
      throw toSandcastError(e);
    }
  }

  // ------------------------------------------------------------ ingestion

  createFromCsv(table: string, text: string, delim?: string): void {
    const path = `${DATA_DIR}${this.fileSeq++}.csv`;
    this.db.registerFileText(path, text);
    try {
      const opts = delim ? `, delim=${sqlString(delim)}` : '';
      this.q(`CREATE OR REPLACE TABLE ${quoteIdent(table)} AS SELECT * FROM read_csv_auto(${sqlString(path)}${opts})`);
    } finally {
      this.db.dropFile(path);
    }
  }

  /** A one-column table (line VARCHAR) with a row per line of text. */
  createFromLines(table: string, lines: string[]): void {
    if (lines.length) this.createFromRows(table, lines.map((line) => ({ line })));
    else {
      this.drop(table);
      this.q(`CREATE TABLE ${quoteIdent(table)} (line VARCHAR)`);
    }
  }

  createFromRows(table: string, rows: Record<string, unknown>[]): void {
    this.drop(table);
    if (rows.length === 0) throw new SandcastError('cannot make a table from an empty array');
    const arrowTable = rowsToArrow(rows);
    try {
      // Go through IPC bytes rather than insertArrowTable: DuckDB may hold a different copy of
      // apache-arrow (CJS vs ESM), and a foreign Table instance is silently ignored.
      this.conn.insertArrowFromIPCStream(tableToIPC(arrowTable, 'stream'), { name: table, create: true });
    } catch (e) {
      throw toSandcastError(e);
    }
  }

  // ------------------------------------------------------------ queries

  /**
   * Validate that `program` is exactly one read-only query (or a DESCRIBE / SUMMARIZE / SHOW of a
   * handle or query), and return it in a form that can follow `CREATE TABLE … AS`, plus the
   * identifiers it mentions (used to materialise handles lazily).
   */
  analyze(program: string): { query: string; identifiers: Set<string> } {
    const toks = this.db.tokenize(program);
    const texts = toks.offsets.map((o, i) => program.slice(o, toks.offsets[i + 1] ?? program.length).trim());
    let end = program.length;
    const significant: number[] = [];
    toks.types.forEach((t, i) => t !== TOKEN.COMMENT && significant.push(i));
    // allow a single trailing semicolon
    const last = significant[significant.length - 1];
    if (last !== undefined && toks.types[last] === TOKEN.OPERATOR && texts[last].startsWith(';')) {
      end = toks.offsets[last];
      significant.pop();
    }
    for (const i of significant) {
      if (toks.types[i] === TOKEN.OPERATOR && texts[i].includes(';')) {
        throw new SandcastError(
          'only one SQL statement per call',
          'Run statements separately; each result is saved as a handle you can query next.',
        );
      }
    }
    const first = significant[0];
    const firstWord = first === undefined ? '' : texts[first].toLowerCase().replace(/^\((.*)$/, '(');
    const head = firstWord.startsWith('(') ? '(' : firstWord.split(/\s/)[0];
    const inspect = INSPECT_STARTS.has(head);
    if (inspect) {
      const target = significant[1] === undefined ? '' : texts[significant[1]].toLowerCase();
      if (target === '' || target.startsWith(';') || CATALOG_LISTINGS.has(target)) {
        throw new SandcastError(
          `${head.toUpperCase()} needs a handle or a query here`,
          'Use sh "ls" to list handles, or e.g. DESCRIBE orders / SUMMARIZE orders.',
        );
      }
    } else if (!QUERY_STARTS.has(head)) {
      throw new SandcastError(
        `only queries are allowed (got ${JSON.stringify(head.toUpperCase() || 'empty program')})`,
        'Use SELECT / WITH / FROM, or DESCRIBE / SUMMARIZE / SHOW <handle>. Results are saved as new handles, so CREATE, INSERT, COPY etc. are not needed.',
      );
    }
    const identifiers = new Set<string>();
    for (const i of significant) {
      if (toks.types[i] === TOKEN.IDENTIFIER || toks.types[i] === TOKEN.KEYWORD) {
        const m = /^"((?:[^"]|"")*)"|^([A-Za-z_][\w]*)/.exec(texts[i]);
        if (m) identifiers.add(m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]);
      }
    }
    const query = program.slice(0, end);
    // The newline keeps a trailing `--` comment from swallowing the closing parenthesis.
    return { query: inspect ? `FROM (${query}\n)` : query, identifiers };
  }

  /** Run a validated query, saving the result as table `name`. */
  createFromQuery(name: string, query: string): void {
    // `query` has been checked to be a single statement, so wrapping it cannot smuggle a second one.
    this.q(`CREATE OR REPLACE TABLE ${quoteIdent(name)} AS\n${query}\n`);
  }

  columns(table: string): Column[] {
    return arrowToRows(this.q(`DESCRIBE ${quoteIdent(table)}`)).map((r) => ({
      name: String(r.column_name),
      type: String(r.column_type),
    }));
  }

  rowCount(table: string): number {
    return Number(arrowToRows(this.q(`SELECT count(*) AS n FROM ${quoteIdent(table)}`))[0].n);
  }

  rows(table: string, limit?: number): Record<string, unknown>[] {
    return arrowToRows(this.q(`SELECT * FROM ${quoteIdent(table)}${limit !== undefined ? ` LIMIT ${limit}` : ''}`));
  }

  summarize(table: string): Record<string, unknown>[] {
    return arrowToRows(this.q(`SUMMARIZE ${quoteIdent(table)}`));
  }

  renameTable(from: string, to: string): void {
    this.q(`ALTER TABLE ${quoteIdent(from)} RENAME TO ${quoteIdent(to)}`);
  }

  drop(table: string): void {
    this.q(`DROP TABLE IF EXISTS ${quoteIdent(table)}`);
  }
}

const sqlString = (s: string) => "'" + s.replace(/'/g, "''") + "'";

// ------------------------------------------------------------ JSON -> Arrow

interface Inferred {
  type: DataType;
  /** Convert a JSON value to what the Arrow builder for `type` expects. */
  conv: (v: unknown) => unknown;
}

const INT32_MAX = 2 ** 31 - 1;

/**
 * Infer one Arrow type for a set of JSON values: numbers, strings and booleans map directly,
 * arrays become LISTs and objects STRUCTs (keys unioned, missing keys null). A column whose
 * values disagree in kind falls back to JSON text, so nothing is lost.
 */
function infer(values: unknown[]): Inferred {
  const present = values.filter((v) => v !== null && v !== undefined);
  const kinds = new Set(present.map((v) => (Array.isArray(v) ? 'array' : typeof v)));
  const asJsonText: Inferred = { type: new Utf8(), conv: (v) => (v == null ? null : typeof v === 'string' ? v : JSON.stringify(v)) };
  if (kinds.size === 0) return { type: new Utf8(), conv: () => null };
  if (kinds.size > 1) return asJsonText;
  const kind = [...kinds][0];
  const id = (v: unknown) => v ?? null;
  switch (kind) {
    case 'string': return { type: new Utf8(), conv: id };
    case 'boolean': return { type: new Bool(), conv: id };
    case 'number': {
      const ints = present.every((v) => Number.isInteger(v) && Math.abs(v as number) <= INT32_MAX);
      return { type: ints ? new Int32() : new Float64(), conv: id };
    }
    case 'array': {
      const child = infer(present.flatMap((v) => v as unknown[]));
      return {
        type: new List(new Field('item', child.type, true)),
        conv: (v) => (v == null ? null : (v as unknown[]).map(child.conv)),
      };
    }
    case 'object': {
      const keys = [...new Set(present.flatMap((v) => Object.keys(v as object)))];
      if (keys.length === 0) return asJsonText;
      const kids = keys.map((k) => [k, infer(present.map((v) => (v as any)[k]))] as const);
      return {
        type: new Struct(kids.map(([k, t]) => new Field(k, t.type, true))),
        conv: (v) => {
          if (v == null) return null;
          const out: Record<string, unknown> = {};
          for (const [k, t] of kids) out[k] = t.conv((v as any)[k]);
          return out;
        },
      };
    }
    default:
      return asJsonText;
  }
}

function rowsToArrow(rows: Record<string, unknown>[]): Table {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cols: Record<string, Vector> = {};
  for (const k of keys) {
    const col = rows.map((r) => r[k]);
    const t = infer(col);
    cols[k] = vectorFromArray(col.map(t.conv), t.type);
  }
  return new Table(cols);
}

function toSandcastError(e: unknown): SandcastError {
  let msg = e instanceof Error ? e.message : String(e);
  try {
    const parsed = JSON.parse(msg);
    if (parsed.exception_message) msg = `${parsed.exception_type} Error: ${parsed.exception_message}`;
  } catch {}
  if (/file system operations are disabled|external extensions is disabled/.test(msg)) {
    return new SandcastError(msg.split('\n')[0], 'SQL can only read sandcast handles; files, URLs and extensions are not available.');
  }
  return new SandcastError(msg.trim());
}
