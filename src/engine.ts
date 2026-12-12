// The environment-agnostic core: a store of named, immutable handles and the `run` dispatcher.
// It runs wherever it is given synchronous DuckDB bindings and a jq instance (a Web Worker in
// the browser, or directly in Node for tests).
import type { Jq } from 'jq-wasm';
import type { DuckDBBindings } from '@duckdb/duckdb-wasm/blocking';
import { Sql } from './sql.ts';
import { runJq, type JqVar } from './jq.ts';
import { runShell, type ShellEnv } from './shell/run.ts';
import {
  DEFAULT_LIMITS, SandcastError,
  type ExportFormat, type HandleInfo, type Kind, type Limits, type LoadOptions, type RunRequest, type RunResult,
} from './types.ts';
import { summaryLine } from './summary.ts';
import { clip, closest, compactJson, countLines, describeShape, rowsToCsv, tablePreview } from './values.ts';

interface Handle {
  name: string;
  kind: Kind;
  source: string;
  /** A DuckDB table of the same name exists. */
  table: boolean;
  /** A jq-style stream of JSON values. A loaded JSON document is a stream of one value. */
  values?: unknown[];
  text?: string;
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const RESERVED = new Set(['stdin']);

export type { ExportFormat };

export class Engine {
  private handles = new Map<string, Handle>();
  private seq = 0;
  private tmpSeq = 0;
  private sql: Sql;
  readonly limits: Limits;

  /** @internal Use `createNodeEngine()` (Node) or the `Sandcast` client (browser). */
  constructor(db: DuckDBBindings, private jq: Jq, limits: Partial<Limits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.sql = new Sql(db, this.limits);
  }

  // ================================================================ public API

  load(name: string, data: unknown, opts: LoadOptions = {}): RunResult {
    return this.guard(() => {
      this.checkName(name);
      const format = opts.format ?? 'auto';
      const source = `load(${format})`;
      if (typeof data !== 'string') {
        if (format !== 'auto' && format !== 'json') throw new SandcastError(`format ${format} needs string data`);
        this.put({ name, kind: 'json', source, table: false, values: [structuredClone(data)] });
      } else if (format === 'json') {
        this.put({ name, kind: 'json', source, table: false, values: [parseJson(data)] });
      } else if (format === 'jsonl') {
        this.put({ name, kind: 'json', source, table: false, values: parseJsonLines(data) });
      } else if (format === 'text') {
        this.put({ name, kind: 'text', source, table: false, text: data });
      } else if (format === 'csv' || format === 'tsv') {
        this.put({ name, kind: 'table', source, table: false, text: data });
        this.sql.createFromCsv(name, data, format === 'tsv' ? '\t' : undefined);
        this.handles.get(name)!.table = true;
      } else {
        const guessed = guessFormat(data);
        return this.load(name, data, { format: guessed });
      }
      return this.result(name, []);
    });
  }

  run(req: RunRequest): RunResult {
    return this.guard(() => {
      const out = req.as ?? this.nextName();
      this.checkName(out);
      const notes: string[] = [];
      switch (req.lang) {
        case 'sql':
          this.runSqlInto(out, req.program, `sql`);
          break;
        case 'jq': {
          const input = req.input === undefined ? null : this.jqInput(this.get(req.input));
          const res = runJq(this.jq, input, req.program, req.flags ?? [], this.jqVars(req.program));
          this.putJqResult(out, res, `jq${req.input ? ` <${req.input}>` : ''}`);
          break;
        }
        case 'sh': {
          const res = runShell(req.program, this.shellEnv(notes), this.limits.maxTextBytes);
          if (res.exitCode !== 0 && res.stderr) {
            throw new SandcastError(res.stderr.trim(), res.hint);
          }
          this.put({ name: out, kind: 'text', source: 'sh', table: false, text: res.stdout });
          if (res.stderr) notes.push(`stderr: ${res.stderr.trim()}`);
          if (res.exitCode !== 0) notes.push(`exit status ${res.exitCode}`);
          break;
        }
        default:
          throw new SandcastError(`unknown lang ${JSON.stringify((req as RunRequest).lang)}`, 'Use "sql", "jq" or "sh".');
      }
      return this.result(out, notes);
    });
  }

  list(): HandleInfo[] {
    return [...this.handles.values()].map((h) => this.info(h));
  }

  /** A detailed, agent-readable description: schema and column stats, or JSON shape, or text stats. */
  describe(name: string): string {
    const h = this.get(name);
    const info = this.info(h);
    const lines = [summaryLine(info)];
    if (h.kind === 'table') {
      const stats = this.sql.summarize(this.tableOf(h));
      lines.push('', tablePreview(
        ['column_name', 'column_type', 'min', 'max', 'approx_unique', 'null_percentage'].map((n) => ({ name: n, type: '' })),
        stats, stats.length,
      ));
    } else if (h.kind === 'json') {
      lines.push(`shape: ${info.shape}`);
    } else {
      lines.push(clip(h.text!, 10, 1000).text);
    }
    return lines.join('\n');
  }

  drop(name: string): void {
    const h = this.get(name);
    if (h.table) this.sql.drop(name);
    this.handles.delete(name);
  }

  export(name: string, format: ExportFormat = 'rows'): unknown {
    const h = this.get(name);
    switch (format) {
      case 'rows': return this.sql.rows(this.tableOf(h));
      case 'json': return h.kind === 'json' ? (h.values!.length === 1 ? h.values![0] : h.values) : this.sql.rows(this.tableOf(h));
      case 'csv': return h.kind === 'table' || h.table ? this.csvOf(h) : this.textOf(h);
      case 'text': return this.textOf(h);
    }
  }

  // ================================================================ conversions

  private tableOf(h: Handle): string {
    if (!h.table) {
      if (h.values) {
        const vals = h.values.length === 1 && Array.isArray(h.values[0]) ? (h.values[0] as unknown[]) : h.values;
        const rows = vals.map((v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : { value: v }));
        this.sql.createFromRows(h.name, rows as Record<string, unknown>[]);
      } else {
        // Text that looks like CSV/TSV parses as such; anything else (logs, records, lists) is
        // a table of lines, so no line is mistaken for a header.
        const text = h.text ?? '';
        const fmt = guessFormat(text);
        if (fmt === 'csv' || fmt === 'tsv') this.sql.createFromCsv(h.name, text, fmt === 'tsv' ? '\t' : undefined);
        else this.sql.createFromLines(h.name, text.split(/\r?\n/).filter((l, i, all) => l !== '' || i < all.length - 1));
      }
      h.table = true;
    }
    return h.name;
  }

  private csvOf(h: Handle): string {
    const t = this.tableOf(h);
    return rowsToCsv(this.sql.columns(t).map((c) => c.name), this.sql.rows(t));
  }

  private textOf(h: Handle): string {
    if (h.text === undefined) {
      if (h.values) {
        h.text = h.values.length === 1
          ? JSON.stringify(h.values[0], null, 2) + '\n'
          : h.values.map((v) => JSON.stringify(v)).join('\n') + '\n';
      } else h.text = this.csvOf(h);
    }
    return h.text;
  }

  /** jq input text for a handle. Tables become one JSON array of row objects. */
  private jqInput(h: Handle): string {
    if (h.values) return h.values.map((v) => JSON.stringify(v)).join('\n');
    if (h.kind === 'table') return JSON.stringify(this.sql.rows(this.tableOf(h)));
    return h.text!;
  }

  /** The handle as a single JSON value, for `$name` references in jq. */
  private jsonValue(h: Handle): unknown {
    const vals = h.values ?? (h.kind === 'table' ? [this.sql.rows(this.tableOf(h))] : parseJsonLines(h.text!));
    return vals.length === 1 ? vals[0] : vals;
  }

  private jqVars(program: string): JqVar[] {
    const vars: JqVar[] = [];
    const seen = new Set<string>();
    for (const m of program.matchAll(/\$([A-Za-z_]\w*)/g)) {
      const h = this.handles.get(m[1]);
      if (h && !seen.has(m[1]) && !/\bas\s*$/.test(program.slice(0, m.index))) {
        seen.add(m[1]);
        vars.push({ name: m[1], json: JSON.stringify(this.jsonValue(h)) });
      }
    }
    return vars;
  }

  // ================================================================ runners

  private runSqlInto(out: string, program: string, source: string, extra?: Map<string, string>): void {
    const { query, identifiers } = this.sql.analyze(program);
    const lower = new Map([...this.handles.keys()].map((k) => [k.toLowerCase(), k]));
    for (const id of identifiers) {
      const name = extra?.has(id) ? undefined : lower.get(id.toLowerCase());
      if (name) this.tableOf(this.handles.get(name)!);
    }
    const tmp = `__sp_tmp_${this.tmpSeq++}`;
    try {
      this.sql.createFromQuery(tmp, query);
    } catch (e) {
      throw this.explainSqlError(e);
    }
    this.removeHandle(out);
    this.sql.renameTable(tmp, out);
    this.handles.set(out, { name: out, kind: 'table', source, table: true });
  }

  private explainSqlError(e: unknown): unknown {
    if (!(e instanceof SandcastError)) return e;
    const m = /Table with name (\S+) does not exist/.exec(e.message);
    if (m) {
      const missing = m[1].replace(/[!"]/g, '');
      const near = closest(missing, [...this.handles.keys()]);
      return new SandcastError(
        e.message.split('\n')[0],
        (near ? `Did you mean ${near}? ` : '') + `Available handles: ${[...this.handles.keys()].join(', ') || '(none)'}`,
      );
    }
    return e;
  }

  private putJqResult(out: string, res: { values?: unknown[]; text?: string }, source: string): void {
    if (res.text !== undefined) this.put({ name: out, kind: 'text', source, table: false, text: res.text });
    else this.put({ name: out, kind: 'json', source, table: false, values: res.values! });
  }

  private shellEnv(notes: string[]): ShellEnv {
    return {
      exists: (name) => this.handles.has(name),
      names: () => [...this.handles.keys()],
      read: (name) => this.textOf(this.get(name)),
      write: (name, text) => {
        this.checkName(name);
        this.put({ name, kind: 'text', source: 'sh >', table: false, text });
        notes.push(`wrote ${name} (${countLines(text)} lines)`);
      },
      jq: (program, flags, file, stdin) => {
        const input = file !== undefined ? this.jqInput(this.get(file)) : stdin;
        const res = runJq(this.jq, input, program, flags, this.jqVars(program));
        if (res.text !== undefined) return { out: res.text, code: res.exitCode };
        const pretty = !flags.includes('-c') && !flags.includes('--compact-output');
        const indent = flags.includes('--tab') ? '\t' : 2;
        const out = res.values!.map((v) => (pretty ? JSON.stringify(v, null, indent) : JSON.stringify(v))).join('\n') + (res.values!.length ? '\n' : '');
        return { out, code: res.exitCode };
      },
      sql: (program, stdin, format) => {
        const tmp = `__sp_tmp_${this.tmpSeq++}`;
        const extra = new Map<string, string>();
        if (stdin !== null) {
          this.sql.createFromCsv('stdin', stdin);
          extra.set('stdin', 'stdin');
        }
        try {
          this.runSqlInto(tmp, program, 'sh sql', extra);
          const h = this.handles.get(tmp)!;
          if (format === 'json') return this.sql.rows(tmp).map((r) => JSON.stringify(r)).join('\n') + '\n';
          if (format === 'table') {
            const cols = this.sql.columns(tmp);
            return tablePreview(cols, this.sql.rows(tmp), this.sql.rowCount(tmp)) + '\n';
          }
          return this.csvOf(h);
        } finally {
          this.removeHandle(tmp);
          if (stdin !== null) this.sql.drop('stdin');
        }
      },
      list: () => this.list().map(summaryLine).join('\n') + (this.handles.size ? '\n' : ''),
      describe: (name) => this.describe(name) + '\n',
    };
  }

  // ================================================================ helpers

  private result(name: string, notes: string[]): RunResult {
    const h = this.get(name);
    const info = this.info(h);
    const { previewRows: rows, previewChars: chars } = this.limits;
    let preview: string;
    let truncated: boolean;
    if (h.kind === 'table') {
      const cols = info.columns!;
      const body = tablePreview(cols, this.sql.rows(name, rows), info.size);
      ({ text: preview, truncated } = clip(body, rows + 3, chars));
      truncated ||= info.size > rows;
    } else if (h.kind === 'json') {
      const text = h.values!.length === 1
        ? compactJson(h.values![0])
        : h.values!.map((v) => JSON.stringify(v)).join('\n');
      ({ text: preview, truncated } = clip(text, h.values!.length === 1 ? rows * 3 : rows, chars));
    } else {
      ({ text: preview, truncated } = clip(h.text!, rows * 2, chars));
    }
    return { ok: true, handle: info, preview, truncated, ms: 0, ...(notes.length ? { notes } : {}) };
  }

  private info(h: Handle): HandleInfo {
    if (h.kind === 'table') {
      return { name: h.name, kind: h.kind, size: this.sql.rowCount(h.name), columns: this.sql.columns(h.name), source: h.source };
    }
    if (h.kind === 'json') {
      const v = h.values!;
      const single = v.length === 1;
      return {
        name: h.name, kind: h.kind, source: h.source,
        size: single ? (Array.isArray(v[0]) ? v[0].length : 1) : v.length,
        shape: single ? describeShape(v[0]) : `stream of ${v.length} values: ${describeShape(v).replace(/^array\[\d+\] of /, '')}`,
      };
    }
    return { name: h.name, kind: h.kind, size: countLines(h.text!), source: h.source };
  }

  private guard(fn: () => RunResult): RunResult {
    const t0 = performance.now();
    try {
      const r = fn();
      if (r.ok) r.ms = Math.round(performance.now() - t0);
      return r;
    } catch (e) {
      if (e instanceof SandcastError) return { ok: false, error: e.message, ...(e.hint ? { hint: e.hint } : {}) };
      return { ok: false, error: `internal error: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  private get(name: string): Handle {
    const h = this.handles.get(name);
    if (!h) {
      const near = closest(name, [...this.handles.keys()]);
      throw new SandcastError(
        `no handle named ${JSON.stringify(name)}`,
        (near ? `Did you mean ${near}? ` : '') + `Available: ${[...this.handles.keys()].join(', ') || '(none)'}`,
      );
    }
    return h;
  }

  private put(h: Handle): void {
    this.removeHandle(h.name);
    this.handles.set(h.name, h);
  }

  private removeHandle(name: string): void {
    const old = this.handles.get(name);
    if (old?.table) this.sql.drop(name);
    this.handles.delete(name);
  }

  private checkName(name: string): void {
    if (!NAME_RE.test(name) || RESERVED.has(name) || name.startsWith('__sp_')) {
      throw new SandcastError(
        `invalid handle name ${JSON.stringify(name)}`,
        'Names are letters, digits and underscores, starting with a letter or underscore (e.g. orders, top_10).',
      );
    }
  }

  private nextName(): string {
    let n: string;
    do n = `r${++this.seq}`;
    while (this.handles.has(n));
    return n;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new SandcastError(`invalid JSON: ${(e as Error).message}`);
  }
}

function parseJsonLines(text: string): unknown[] {
  const t = text.trim();
  if (t === '') return [];
  try {
    return [JSON.parse(t)];
  } catch {}
  const out: unknown[] = [];
  let n = 0;
  for (const line of text.split('\n')) {
    n++;
    if (line.trim() === '') continue;
    try {
      out.push(JSON.parse(line));
    } catch (e) {
      throw new SandcastError(`invalid JSON on line ${n}: ${(e as Error).message}`);
    }
  }
  return out;
}

function guessFormat(text: string): 'json' | 'jsonl' | 'csv' | 'tsv' | 'text' {
  const t = text.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      JSON.parse(t);
      return 'json';
    } catch {
      try {
        parseJsonLines(t);
        return 'jsonl';
      } catch {}
    }
  }
  const lines = text.split(/\r?\n/).filter((l) => l !== '').slice(0, 20);
  if (lines.length >= 2) {
    for (const [delim, fmt] of [['\t', 'tsv'], [',', 'csv'], [';', 'csv'], ['|', 'csv']] as const) {
      const counts = lines.map((l) => l.split(delim).length);
      if (counts[0] > 1 && counts.every((c) => c === counts[0])) return fmt;
    }
    // quoted CSV fields may contain commas; accept if most lines agree
    const counts = lines.map((l) => l.split(',').length);
    if (counts[0] > 1 && counts.filter((c) => c === counts[0]).length >= lines.length * 0.8) return 'csv';
  }
  return 'text';
}
