// Conversions between Arrow results, plain JS values, CSV text and agent-facing previews.
import { DataType, type Table, type Field } from 'apache-arrow';
import type { Column } from './types.ts';

// ---------------------------------------------------------------- Arrow -> JS

function conv(v: any, type: DataType): unknown {
  if (v === null || v === undefined) return null;
  if (DataType.isInt(type)) {
    if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
    return v;
  }
  if (DataType.isDate(type)) return new Date(Number(v)).toISOString().slice(0, 10);
  if (DataType.isTimestamp(type)) {
    return new Date(Number(v)).toISOString().replace('T', ' ').replace(/(\.000)?Z$/, '');
  }
  if (DataType.isList(type) || DataType.isFixedSizeList(type)) {
    const child = type.children[0].type;
    return Array.from(v as Iterable<unknown>, (x) => conv(x, child));
  }
  if (DataType.isStruct(type)) {
    const out: Record<string, unknown> = {};
    for (const f of type.children as Field[]) out[f.name] = conv(v[f.name], f.type);
    return out;
  }
  if (DataType.isMap(type)) {
    const entry = type.children[0].type as DataType;
    const valueType = (entry.children as Field[])[1].type;
    const out: Record<string, unknown> = {};
    for (const [k, x] of v as Iterable<[unknown, unknown]>) out[String(k)] = conv(x, valueType);
    return out;
  }
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (ArrayBuffer.isView(v)) return String(v);
  return v;
}

export function arrowToRows(table: Table): Record<string, unknown>[] {
  const fields = table.schema.fields;
  const cols = fields.map((_, i) => table.getChildAt(i)!);
  const rows: Record<string, unknown>[] = new Array(table.numRows);
  for (let r = 0; r < table.numRows; r++) {
    const row: Record<string, unknown> = {};
    for (let c = 0; c < fields.length; c++) row[fields[c].name] = conv(cols[c].get(r), fields[c].type);
    rows[r] = row;
  }
  return rows;
}

// ---------------------------------------------------------------- CSV

function csvField(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function rowsToCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.map(csvField).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvField(r[c])).join(','));
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- JSON shape

interface Shape {
  prims: Set<string>;
  arr?: Shape;
  arrEmpty?: boolean;
  obj?: Map<string, { s: Shape; c: number }>;
  objCount: number;
}

const newShape = (): Shape => ({ prims: new Set(), objCount: 0 });

function observe(sh: Shape, v: unknown, depth: number): void {
  if (v === null) sh.prims.add('null');
  else if (Array.isArray(v)) {
    sh.arr ??= newShape();
    if (v.length === 0) sh.arrEmpty = true;
    if (depth < 4) for (const x of v.slice(0, 200)) observe(sh.arr, x, depth + 1);
  } else if (typeof v === 'object') {
    sh.obj ??= new Map();
    sh.objCount++;
    if (depth < 4) {
      for (const [k, x] of Object.entries(v as object)) {
        let e = sh.obj.get(k);
        if (!e) sh.obj.set(k, (e = { s: newShape(), c: 0 }));
        e.c++;
        observe(e.s, x, depth + 1);
      }
    }
  } else sh.prims.add(typeof v);
}

/** What kind of values a shape holds, for spotting map-like objects. */
const kindOf = (sh: Shape) => [...sh.prims].filter((p) => p !== 'null').sort().join('|') + (sh.arr ? '|array' : '') + (sh.obj ? '|object' : '');

function mergeShape(into: Shape, from: Shape): void {
  for (const p of from.prims) into.prims.add(p);
  if (from.arr) mergeShape((into.arr ??= newShape()), from.arr);
  if (from.arrEmpty) into.arrEmpty = true;
  if (from.obj) {
    into.obj ??= new Map();
    for (const [k, e] of from.obj) {
      let t = into.obj.get(k);
      if (!t) into.obj.set(k, (t = { s: newShape(), c: 0 }));
      t.c += e.c;
      mergeShape(t.s, e.s);
    }
  }
  into.objCount += from.objCount;
}

function render(sh: Shape, depth: number): string {
  const parts: string[] = [...sh.prims].filter((p) => p !== 'null');
  if (sh.arr) {
    const inner = render(sh.arr, depth + 1);
    parts.push(inner ? `array of ${inner.includes(' | ') ? `(${inner})` : inner}` : 'array');
  }
  if (sh.obj) {
    if (depth > 3) parts.push('{…}');
    else {
      const keys = [...sh.obj.entries()];
      // Objects used as maps (many keys whose values share a shape, e.g. keyed by name or year)
      // render as one entry: {63 keys like "Afghanistan", "Argentina", …: {...}}.
      if (keys.length > 8 && new Set(keys.map(([, e]) => kindOf(e.s))).size === 1) {
        const merged = newShape();
        for (const [, e] of keys) mergeShape(merged, e.s);
        const eg = keys.slice(0, 2).map(([k]) => JSON.stringify(k)).join(', ');
        parts.push(`{${keys.length} keys like ${eg}, …: ${render(merged, depth + 1) || 'null'}}`);
        if (sh.prims.has('null')) parts.push('null');
        return parts.join(' | ');
      }
      const shown = keys.slice(0, 15).map(([k, e]) => {
        const opt = e.c < sh.objCount ? '?' : '';
        const key = /^[A-Za-z_][\w]*$/.test(k) ? k : JSON.stringify(k);
        return `${key}${opt}: ${render(e.s, depth + 1) || 'null'}`;
      });
      if (keys.length > 15) shown.push(`…+${keys.length - 15} keys`);
      parts.push(`{${shown.join(', ')}}`);
    }
  }
  if (sh.prims.has('null')) parts.push('null');
  return parts.join(' | ');
}

/** A compact type summary of a JSON value (samples up to 200 array elements per level). */
export function describeShape(v: unknown): string {
  if (Array.isArray(v)) {
    const sh = newShape();
    for (const x of v.slice(0, 200)) observe(sh, x, 1);
    const inner = render(sh, 1);
    return `array[${v.length}]${inner ? ' of ' + inner : ''}`;
  }
  const sh = newShape();
  observe(sh, v, 0);
  return render(sh, 0);
}

// ---------------------------------------------------------------- previews

/**
 * JSON that stays on one line when it fits in `width` columns and breaks only where needed.
 * Far denser than JSON.stringify(v, null, 2) for the small arrays and records agents look at.
 */
export function compactJson(v: unknown, width = 100, indent = ''): string {
  const flat = JSON.stringify(v) ?? 'null';
  if (flat.length + indent.length <= width || v === null || typeof v !== 'object') return flat;
  const inner = indent + '  ';
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]';
    return `[\n${v.map((x) => inner + compactJson(x, width, inner)).join(',\n')}\n${indent}]`;
  }
  const entries = Object.entries(v as object);
  if (entries.length === 0) return '{}';
  return `{\n${entries.map(([k, x]) => `${inner}${JSON.stringify(k)}: ${compactJson(x, width, inner + ' '.repeat(k.length + 4))}`).join(',\n')}\n${indent}}`;
}

function cell(v: unknown, max = 48): string {
  let s = v === null || v === undefined ? 'null' : typeof v === 'object' ? JSON.stringify(v)
    // Floats print with up to 6 significant digits; the handle keeps full precision.
    : typeof v === 'number' && !Number.isInteger(v) ? String(Number(v.toPrecision(6)))
    : String(v);
  s = s.replace(/\r?\n/g, '⏎').replace(/\|/g, '\\|');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

export function tablePreview(columns: Column[], rows: Record<string, unknown>[], total: number): string {
  const head = `| ${columns.map((c) => c.name).join(' | ')} |`;
  const sep = `|${columns.map(() => '---').join('|')}|`;
  // A single text column (e.g. log lines) gets room to show whole records.
  const max = columns.length === 1 ? 240 : 48;
  const body = rows.map((r) => `| ${columns.map((c) => cell(r[c.name], max)).join(' | ')} |`);
  const lines = [head, sep, ...body];
  if (total > rows.length) lines.push(`… ${total - rows.length} more rows`);
  return lines.join('\n');
}

/** Truncate text to at most `maxLines` lines and `maxChars` characters. */
export function clip(text: string, maxLines: number, maxChars: number): { text: string; truncated: boolean } {
  let out = text;
  let truncated = false;
  const lines = out.split('\n');
  if (lines.length > maxLines + 1 || (lines.length === maxLines + 1 && lines[maxLines] !== '')) {
    out = lines.slice(0, maxLines).join('\n');
    truncated = true;
  }
  if (out.length > maxChars) {
    out = out.slice(0, maxChars);
    truncated = true;
  }
  return { text: out, truncated };
}

export function countLines(text: string): number {
  if (text === '') return 0;
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return text.endsWith('\n') ? n : n + 1;
}

/** Levenshtein distance, for "did you mean" hints. */
export function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export function closest(name: string, candidates: string[]): string | undefined {
  let best: string | undefined;
  let bestD = Infinity;
  for (const c of candidates) {
    const dist = editDistance(name.toLowerCase(), c.toLowerCase());
    if (dist < bestD) [best, bestD] = [c, dist];
  }
  return best !== undefined && bestD <= Math.max(2, Math.floor(name.length / 3)) ? best : undefined;
}
