// The agent-facing surface: one tool definition plus text formatting of results.
// The description is the main lever on how fluently a model uses sandcast; keep it short,
// concrete, and in terms of tools the model already knows.
import type { HandleInfo, RunRequest, RunResult } from './types.ts';
import { summaryLine } from './summary.ts';

export const TOOL_NAME = 'sandcast';

export const TOOL_DESCRIPTION = `Run a data program in a sandbox over named datasets ("handles"). Pick a language:

sql: one DuckDB SQL query (SELECT / WITH / FROM / PIVOT / UNPIVOT ...). Handles are tables: SELECT * FROM orders. Full DuckDB dialect: joins, GROUP BY ALL, window functions, QUALIFY, PIVOT, regexp_matches/regexp_extract, strftime, list and struct functions, SELECT * EXCLUDE (...), USING SAMPLE. JSON handles become tables of their array elements; nested objects are STRUCTs (col.field) and arrays are LISTs (unnest(col)). Text handles that aren't CSV are tables with one column, line (one row per line). DESCRIBE / SUMMARIZE / SHOW name (or a query) give column types and per-column stats. Quote identifiers that are keywords ("group", "year", "open"). No DDL or DML: the result is saved for you.

jq: a jq 1.8 filter. Set input to the handle to read (omit it for null input). Any handle can also be referenced as $name inside the filter. jq is handy for reshaping nested JSON into rows, e.g. to_entries[] | {key, x: .value.x}. Table handles read as an array of row objects. Optional flags such as ["-r"] or ["--arg", "k", "v"].

sh: a shell pipeline in which handles act as files. Commands: cat head tail cut grep egrep fgrep sed sort uniq wc tr jq sql seq nl tac rev column paste tee echo printf ls describe. Supports | ; && || and "> name" / ">> name" to save a handle. Inside a pipeline, sql "SELECT ..." sees piped CSV as the table stdin. Regexes are RE2 (no backreferences or lookaround). There are no variables, globs, subshells, awk, files or network.

Each call saves its result as a new handle, named by "as" or else r1, r2, ..., and returns a preview, so chain steps by name instead of repeating work. Use sh with "ls" or "describe NAME" to inspect data.`;

export const TOOL_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    lang: { type: 'string', enum: ['sql', 'jq', 'sh'], description: 'Program language.' },
    program: { type: 'string', description: 'The SQL query, jq filter or shell pipeline.' },
    input: { type: 'string', description: 'jq only: handle to use as input.' },
    as: { type: 'string', description: 'Name to save the result under (letters, digits, _).' },
    flags: { type: 'array', items: { type: 'string' }, description: 'jq only: CLI flags, e.g. ["-r"].' },
  },
  required: ['lang', 'program'],
  additionalProperties: false,
} as const;

/** Tool definition in the shape the Anthropic Messages API expects (`tools: [sandcastTool]`). */
export const sandcastTool = {
  name: TOOL_NAME,
  description: TOOL_DESCRIPTION,
  input_schema: TOOL_INPUT_SCHEMA,
};

/** Render a run result as the text an agent sees as the tool result. */
export function formatResult(r: RunResult): string {
  if (!r.ok) return `error: ${r.error}${r.hint ? `\nhint: ${r.hint}` : ''}`;
  const lines = [`ok: ${summaryLine(r.handle)} [${r.ms} ms]`];
  if (r.notes?.length) lines.push(...r.notes.map((n) => `note: ${n}`));
  if (r.handle.kind === 'text' && r.handle.size === 0) lines.push('(empty output)');
  else lines.push(r.preview.replace(/\n$/, ''));
  if (r.truncated) lines.push(`(preview truncated; the full result is in handle ${r.handle.name})`);
  return lines.join('\n');
}

/** A short inventory of handles, suitable for a system prompt. */
export function formatHandles(handles: HandleInfo[]): string {
  if (!handles.length) return 'No datasets are loaded.';
  return 'Datasets available to the sandcast tool:\n' + handles.map((h) => `- ${summaryLine(h)}`).join('\n');
}

/** Coerce untrusted tool-call input into a RunRequest, reporting problems as tool errors. */
export function parseToolInput(input: unknown): RunRequest | { error: string } {
  if (typeof input !== 'object' || input === null) return { error: 'tool input must be an object' };
  const o = input as Record<string, unknown>;
  if (o.lang !== 'sql' && o.lang !== 'jq' && o.lang !== 'sh') return { error: 'lang must be "sql", "jq" or "sh"' };
  if (typeof o.program !== 'string') return { error: 'program must be a string' };
  for (const k of ['input', 'as'] as const) {
    if (o[k] !== undefined && typeof o[k] !== 'string') return { error: `${k} must be a string` };
  }
  if (o.flags !== undefined && !(Array.isArray(o.flags) && o.flags.every((f) => typeof f === 'string'))) {
    return { error: 'flags must be an array of strings' };
  }
  return {
    lang: o.lang, program: o.program,
    ...(o.input !== undefined ? { input: o.input as string } : {}),
    ...(o.as !== undefined ? { as: o.as as string } : {}),
    ...(o.flags !== undefined ? { flags: o.flags as string[] } : {}),
  };
}
