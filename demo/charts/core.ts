// Shared plumbing for the chart tools: the tool shape, input checking with agent-readable
// errors, and the frame (title, legend, axes) every chart draws into.
//
// Charts are deliberately strict about the shape of their input (one row per mark, typed
// columns, no duplicate keys). They never aggregate, pivot or parse for the agent: that is
// sandcast's job, and a precise error with a hint teaches the agent what to do there.
import * as d3 from 'd3';

export type Row = Record<string, unknown>;

export interface ParamSpec {
  type: 'string' | 'number' | 'boolean' | 'array';
  description: string;
  enum?: readonly string[];
  items?: { type: 'string' };
}

export interface ChartTool {
  /** Tool name given to the model, e.g. chart_stacked_bar. */
  name: string;
  /** Human title, matching the d3 gallery example it is based on. */
  title: string;
  /** The d3 gallery notebook it is modeled on. */
  gallery: string;
  description: string;
  params: Record<string, ParamSpec>;
  required: string[];
  /** Params whose value is a handle name; the dispatcher fetches their rows. */
  handles: string[];
  render(input: Record<string, any>, data: Record<string, Row[]>, doc: Document): Rendered;
}

export interface Rendered {
  svg: SVGSVGElement;
  /** One or two lines for the agent describing what was drawn (not the answer). */
  summary: string;
  notes?: string[];
}

/** An error the agent can act on. */
export class ChartError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.hint = hint;
    this.name = 'ChartError';
  }
}

// ------------------------------------------------------------------ palette (light surface)

export const INK = { surface: '#fcfcfb', primary: '#0b0b0b', secondary: '#52514e', muted: '#898781', grid: '#e1e0d9', axis: '#c3c2b7', neutral: '#d9d8d3' };
/** Categorical slots, in fixed order. Never cycled: charts cap or fold to "Other". */
export const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];
export const OTHER = '#b4b2ab';
/** Fill for exact zeros on a zero-floored sequential scale. */
export const ZERO = '#efeeea';
export const MAX_SERIES = SERIES.length;
/** Sequential blue ramp, light to dark. */
export const SEQ = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b'];
export const seqInterp = d3.interpolateRgbBasis(SEQ);
/** Diverging: red (negative) through gray to blue (positive). */
export const DIV_NEG = ['#7f1d1d', '#b42f2f', '#e34948', '#f09a99'];
export const DIV_POS = ['#9ec5f4', '#3987e5', '#1c5cab', '#0d366b'];
export const DIV_MID = '#e6e5e0';
export const divInterp = d3.interpolateRgbBasis([...DIV_NEG, DIV_MID, ...DIV_POS]);
export const FONT = 'DejaVu Sans, Helvetica, Arial, sans-serif';

// ------------------------------------------------------------------ input checking

export function str(input: Record<string, any>, key: string, fallback?: string): string {
  const v = input[key] ?? fallback;
  if (v === undefined) throw new ChartError(`missing parameter "${key}"`);
  if (typeof v !== 'string') throw new ChartError(`parameter "${key}" must be a string (a column name)`);
  return v;
}

export function strs(input: Record<string, any>, key: string): string[] | undefined {
  const v = input[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((s) => typeof s === 'string')) throw new ChartError(`parameter "${key}" must be an array of strings`);
  return v;
}

export function rowsOf(data: Record<string, Row[]>, key: string): Row[] {
  const rows = data[key];
  if (!rows?.length) throw new ChartError(`handle for "${key}" is empty`);
  return rows;
}

const levenshtein = (a: string, b: string) => {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]++;
    for (let j = 1; j <= b.length; j++) {
      const cur = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return dp[b.length];
};

/** Check a column exists; the error lists the columns that do. */
export function column(rows: Row[], name: string, param: string): string {
  const cols = Object.keys(rows[0]);
  if (cols.includes(name)) return name;
  if (name.includes('.') && cols.includes(name.split('.')[0])) {
    throw new ChartError(`${param}: column "${name}" not found: charts can't reach into nested fields`, `Flatten it with sandcast first, e.g. SELECT ${name.split('.')[0]}.${name.split('.').slice(1).join('.')} AS ${name.split('.').pop()} FROM ... in sql.`);
  }
  const ci = cols.find((c) => c.toLowerCase() === name.toLowerCase());
  const near = ci ?? cols.map((c) => [c, levenshtein(c.toLowerCase(), name.toLowerCase())] as const).sort((a, b) => a[1] - b[1]).find(([, d]) => d <= 2)?.[0];
  throw new ChartError(`${param}: column "${name}" not found${near ? ` (did you mean "${near}"?)` : ''}`, `${shapeHint(rows)}`);
}

/** Describe what a handle looks like when its columns don't fit, and what to do about it. */
function shapeHint(rows: Row[]): string {
  const cols = Object.keys(rows[0]);
  const list = cols.length > 30 ? `${cols.slice(0, 20).map((c) => JSON.stringify(c)).join(', ')}, … (${cols.length} in all)` : cols.map((c) => JSON.stringify(c)).join(', ');
  if (cols.length === 1 && cols[0] === 'line') return 'This is a text handle (one column, line). Parse the lines into columns with sandcast first, e.g. regexp_extract(line, ...) in sql.';
  const nested = cols.filter((c) => rows[0][c] !== null && typeof rows[0][c] === 'object');
  if (nested.length) return `Columns are: ${list}. ${nested.length === cols.length ? 'All of them hold' : `${nested.slice(0, 3).map((c) => JSON.stringify(c)).join(', ')} hold`} nested objects or lists: flatten the data into one row per mark with sandcast first (jq, or unnest / struct.field in sql).`;
  if (cols.length > 20 && rows.length < cols.length) return `Columns are: ${list}. This looks like a wide table: reshape it to long format with UNPIVOT in sql first.`;
  return `Columns are: ${list}.`;
}

const show = (v: unknown) => { const s = JSON.stringify(v) ?? String(v); return s.length > 60 ? s.slice(0, 57) + '…"' : s; };

/** Numbers from a column. Nulls are dropped (reported); anything else non-numeric is an error. */
export function numbers(rows: Row[], name: string, param: string): { values: (number | null)[]; nulls: number } {
  column(rows, name, param);
  let nulls = 0;
  const bad: unknown[] = [];
  const values = rows.map((r) => {
    const v = r[name];
    if (v === null || v === undefined || v === '') { nulls++; return null; }
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?([eE][-+]?\d+)?\s*$/.test(v)) return Number(v);
    if (bad.length < 3) bad.push(v);
    return null;
  });
  if (bad.length) {
    throw new ChartError(
      `${param}: column "${name}" must be numeric, but has values like ${bad.map(show).join(', ')}`,
      'Convert it with sandcast first, e.g. a CAST, regexp_extract or replace in sql.',
    );
  }
  return { values, nulls };
}

/** Dates from a column: ISO dates or timestamps (strings), or epoch milliseconds are not accepted. */
export function dates(rows: Row[], name: string, param: string): Date[] {
  column(rows, name, param);
  return rows.map((r) => {
    const v = r[name];
    const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?(Z)?$/.test(v)
      ? new Date(v.length === 10 ? `${v}T00:00:00Z` : v.replace(' ', 'T') + (v.endsWith('Z') ? '' : 'Z'))
      : null;
    if (!d || Number.isNaN(+d)) {
      throw new ChartError(
        `${param}: column "${name}" must hold ISO dates (YYYY-MM-DD or YYYY-MM-DD HH:MM:SS), but has ${show(v)}`,
        'Convert it with sandcast first, e.g. strptime(col, \'%m/%d/%Y\')::DATE or to_timestamp(ms / 1000) in sql.',
      );
    }
    return d;
  });
}

/** A time-or-number axis column: dates if the values look like ISO dates, else numbers. */
export function axisValues(rows: Row[], name: string, param: string): { values: (Date | number)[]; time: boolean } {
  column(rows, name, param);
  const first = rows.find((r) => r[name] !== null && r[name] !== undefined)?.[name];
  if (typeof first === 'string' && /^\d{4}-\d{2}-\d{2}/.test(first)) return { values: dates(rows, name, param), time: true };
  const { values, nulls } = numbers(rows, name, param);
  if (nulls) throw new ChartError(`${param}: column "${name}" has ${nulls} empty values`, 'Filter them out first.');
  return { values: values as number[], time: false };
}

/** Notes collected while rendering, reported with the result. */
export const pendingNotes: string[] = [];

export function labels(rows: Row[], name: string, param: string): string[] {
  column(rows, name, param);
  let nulls = 0;
  const out = rows.map((r) => (r[name] === null || r[name] === undefined ? (nulls++, '(null)') : String(r[name])));
  if (nulls) pendingNotes.push(`${param}: ${nulls} rows have a null ${name}, drawn as "(null)"; filter them out if that isn't meant`);
  return out;
}

/** Error if a key combination repeats: charts draw one mark per key, they don't aggregate. */
export function unique(keys: string[], what: string, cols: string[]): void {
  const seen = new Map<string, number>();
  for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + 1);
  const dups = [...seen].filter(([, n]) => n > 1);
  if (dups.length) {
    throw new ChartError(
      `${dups.length} ${what} appear more than once, e.g. ${dups.slice(0, 3).map(([k, n]) => `${k.split('\u0000').join(' / ')} (${n}×)`).join(', ')}`,
      `This chart draws one mark per ${what.replace(/s$/, '')} and does not aggregate. Aggregate first, e.g. GROUP BY ${cols.join(', ')} in sql.`,
    );
  }
}

export function cap(n: number, max: number, what: string, hint: string): void {
  if (n > max) throw new ChartError(`too many ${what}: ${n} (at most ${max})`, hint);
}

export const key = (...parts: unknown[]) => parts.map(String).join('\u0000');

/** Distinct values in first-seen order. */
export const distinct = <T>(xs: T[]): T[] => [...new Set(xs)];

/** Categorical color for each name, in fixed slot order; names past the cap get OTHER. */
export function colorMap(names: string[]): (name: string) => string {
  const m = new Map(names.map((n, i) => [n, i < SERIES.length ? SERIES[i] : OTHER]));
  return (n) => m.get(n) ?? OTHER;
}

/** Order a categorical domain: explicit list first (validated), else natural order. */
export function ordered(found: string[], order: string[] | undefined, param: string): string[] {
  if (!order) return found;
  const missing = order.filter((o) => !found.includes(o));
  if (missing.length) throw new ChartError(`${param}: ${missing.map(show).join(', ')} not found in the data`, `Values present: ${found.slice(0, 30).map(show).join(', ')}${found.length > 30 ? ', …' : ''}.`);
  return [...order, ...found.filter((f) => !order.includes(f))];
}

/** Sort categories naturally: numbers numerically, else as given. */
export function natural(xs: string[]): string[] {
  return xs.every((x) => x !== '' && !Number.isNaN(Number(x))) ? [...xs].sort((a, b) => Number(a) - Number(b)) : xs;
}

export const fmt = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e9) return d3.format('.3~s')(v).replace('G', 'B');
  if (a >= 1e4) return d3.format('.3~s')(v);
  if (a >= 100 || Number.isInteger(v)) return d3.format(',.0f')(v);
  return d3.format('.3~g')(v);
};

// ------------------------------------------------------------------ frame

export interface Frame {
  svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  /** Plot area group, translated to the margins. */
  g: d3.Selection<SVGGElement, unknown, null, undefined>;
  width: number;
  height: number;
  /** Plot area size. */
  w: number;
  h: number;
  margin: { top: number; right: number; bottom: number; left: number };
}

export interface FrameOpts {
  width?: number;
  height?: number;
  title?: string;
  subtitle?: string;
  margin?: Partial<Frame['margin']>;
  legend?: { name: string; color: string }[];
}

const svgNS = 'http://www.w3.org/2000/svg';

export function frame(doc: Document, o: FrameOpts): Frame {
  const width = o.width ?? 820;
  const height = o.height ?? 500;
  const el = doc.createElementNS(svgNS, 'svg') as SVGSVGElement;
  const svg = d3.select(el)
    .attr('xmlns', svgNS)
    .attr('width', width).attr('height', height)
    .attr('viewBox', `0 0 ${width} ${height}`)
    .attr('font-family', FONT).attr('font-size', 11).attr('fill', INK.primary);
  svg.append('rect').attr('width', width).attr('height', height).attr('fill', INK.surface);
  let top = 14;
  if (o.title) {
    svg.append('text').attr('x', 16).attr('y', top + 13).attr('font-size', 15).attr('font-weight', 600).text(o.title);
    top += 22;
  }
  if (o.subtitle) {
    svg.append('text').attr('x', 16).attr('y', top + 11).attr('fill', INK.secondary).attr('font-size', 11.5).text(o.subtitle);
    top += 18;
  }
  if (o.legend?.length) top += legend(svg, o.legend, 16, top + 4, width - 32) + 20;
  const margin = { top: top + 10, right: 24, bottom: 36, left: 56, ...o.margin };
  if (o.margin?.top !== undefined) margin.top = top + o.margin.top;
  const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);
  return { svg, g, width, height, w: width - margin.left - margin.right, h: height - margin.top - margin.bottom, margin };
}

/** Swatch legend laid out in rows; returns the height used. */
export function legend(svg: d3.Selection<any, unknown, null, undefined>, items: { name: string; color: string }[], x0: number, y0: number, maxW: number): number {
  const g = svg.append('g');
  let x = x0, y = y0;
  for (const it of items) {
    const w = 18 + it.name.length * 6.4 + 14;
    if (x > x0 && x + w > x0 + maxW) { x = x0; y += 17; }
    g.append('rect').attr('x', x).attr('y', y).attr('width', 11).attr('height', 11).attr('rx', 2).attr('fill', it.color);
    g.append('text').attr('x', x + 16).attr('y', y + 9.5).attr('fill', INK.secondary).text(it.name);
    x += w;
  }
  return y - y0 + 14;
}

export function xAxis(f: Frame, scale: any, o: { ticks?: number; format?: any; label?: string; rotate?: boolean } = {}) {
  const ax = f.g.append('g').attr('transform', `translate(0,${f.h})`).call(
    (d3.axisBottom(scale) as any).ticks(o.ticks ?? Math.max(2, Math.floor(f.w / 90))).tickFormat(o.format ?? null).tickSizeOuter(0),
  );
  styleAxis(ax);
  if (o.rotate) ax.selectAll('text').attr('text-anchor', 'end').attr('transform', 'rotate(-35)').attr('dx', '-0.4em').attr('dy', '0.6em');
  if (o.label) f.g.append('text').attr('x', f.w).attr('y', f.h + 32).attr('text-anchor', 'end').attr('fill', INK.secondary).text(o.label);
  return ax;
}

export function yAxis(f: Frame, scale: any, o: { ticks?: number; format?: any; label?: string; grid?: boolean } = {}) {
  const n = o.ticks ?? Math.max(2, Math.floor(f.h / 60));
  // Log scales: label only some ticks (1, 2, 5 × 10^k) so labels don't pile up.
  const dom = scale.domain();
  const wide = scale.base && dom[1] / dom[0] > 20;
  const format = wide ? scale.tickFormat(n, o.format ?? ((v: number) => fmt(v))) : o.format ?? null;
  const ax = f.g.append('g').call((d3.axisLeft(scale) as any).ticks(n).tickFormat(format).tickSizeOuter(0));
  styleAxis(ax);
  if (o.grid !== false && scale.ticks) {
    ax.selectAll('.tick line').clone().attr('x2', f.w).attr('stroke', INK.grid).attr('stroke-opacity', 1);
  }
  if (o.label) f.g.append('text').attr('x', -f.margin.left + 4).attr('y', -12).attr('fill', INK.secondary).text(o.label);
  return ax;
}

/** A log domain padded a little beyond the data (log scales shouldn't be niced to whole decades). */
export const logDomain = (ext: [number, number]): [number, number] => [ext[0] / 1.08, ext[1] * 1.08];

export function styleAxis(ax: d3.Selection<any, unknown, null, undefined>) {
  ax.attr('font-family', FONT).attr('font-size', 10.5);
  ax.select('.domain').attr('stroke', INK.axis);
  ax.selectAll('.tick line').attr('stroke', INK.axis);
  ax.selectAll('.tick text').attr('fill', INK.secondary);
}

/** Truncate a label to roughly n characters. */
export const clipLabel = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Add a hover tooltip to a mark (shown in browsers; ignored in PNG). */
export function tip(sel: d3.Selection<any, any, any, any>, text: (d: any) => string) {
  sel.append('title').text(text);
}

export const numberFormat = (scaleDomainMax: number) => (v: d3.NumberValue) => fmt(+v);

export const timeOrLinear = (time: boolean): any => (time ? d3.scaleUtc() : d3.scaleLinear());
