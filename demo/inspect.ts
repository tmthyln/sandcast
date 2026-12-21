// Human-only view of a handle's full data. The agent only ever sees bounded previews and
// summaries; this lets the person running the playground check what is actually there.
import type { HandleInfo, Sandcast } from '../src/index.ts';

const PAGE_ROWS = 200;
const PAGE_LINES = 500;

type Mode = 'table' | 'raw';
type Row = Record<string, unknown>;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}) =>
  Object.assign(document.createElement(tag), props);

function cellText(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object' && v !== null) return JSON.stringify(v);
  return String(v);
}

function compare(a: unknown, b: unknown): number {
  const an = a === null || a === undefined, bn = b === null || b === undefined;
  if (an || bn) return an === bn ? 0 : an ? 1 : -1; // nulls last
  if ((typeof a === 'number' || typeof a === 'bigint') && (typeof b === 'number' || typeof b === 'bigint')) return a < b ? -1 : a > b ? 1 : 0;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  return cellText(a).localeCompare(cellText(b), undefined, { numeric: true });
}

export class Inspector {
  private info?: HandleInfo;
  private mode: Mode = 'table';
  private page = 0;
  private sort?: { col: string; dir: 1 | -1 };
  private rows?: Row[];
  private lines?: string[];
  private agentView?: string;
  /** Bumped whenever the selection or data changes, so stale async renders are dropped. */
  private gen = 0;

  constructor(private sp: Sandcast, private onSelect: (name?: string) => void) {
    for (const b of document.querySelectorAll<HTMLButtonElement>('#ins-mode button')) {
      b.onclick = () => { this.mode = b.dataset.mode as Mode; this.page = 0; this.render(); };
    }
    $<HTMLInputElement>('ins-filter').oninput = () => { this.page = 0; this.render(); };
    $('ins-prev').onclick = () => { this.page = Math.max(0, this.page - 1); this.render(); };
    $('ins-next').onclick = () => { this.page++; this.render(); };
    $('ins-download').onclick = () => this.download();
  }

  get current(): string | undefined { return this.info?.name; }

  /** Select a handle. Tables open as a table; JSON and text open raw. */
  open(info: HandleInfo) {
    const same = this.info?.name === info.name;
    this.info = info;
    if (!same) {
      this.mode = info.kind === 'table' ? 'table' : 'raw';
      this.page = 0;
      this.sort = undefined;
      $<HTMLInputElement>('ins-filter').value = '';
    }
    this.invalidate();
    this.onSelect(info.name);
    return this.render();
  }

  /** Call after the handle list changes: a handle may have been replaced or dropped. */
  sync(list: HandleInfo[]) {
    if (!this.info) return;
    const next = list.find((h) => h.name === this.info!.name);
    if (!next) {
      this.info = undefined;
      this.invalidate();
      this.onSelect(undefined);
      this.render();
    } else if (next.source !== this.info.source || next.size !== this.info.size || next.kind !== this.info.kind) {
      this.info = next;
      this.invalidate();
      if (!$('ins-body').closest<HTMLElement>('[data-view]')!.hidden) this.render();
    }
  }

  private invalidate() {
    this.gen++;
    this.rows = this.lines = this.agentView = undefined;
  }

  async render(): Promise<void> {
    const body = $('ins-body');
    const info = this.info;
    for (const b of document.querySelectorAll<HTMLButtonElement>('#ins-mode button')) b.setAttribute('aria-pressed', String(b.dataset.mode === this.mode));
    $('ins-name').textContent = info?.name ?? 'No handle selected';
    $('ins-kind').hidden = !info;
    $('ins-kind').textContent = info?.kind ?? '';
    $('ins-meta').textContent = info ? `${info.size} ${info.kind === 'table' ? 'rows' : info.kind === 'json' ? 'items' : 'lines'} · from ${info.source}` : '';
    $<HTMLButtonElement>('ins-download').disabled = !info;
    if (!info) {
      body.replaceChildren(el('pre', { className: 'raw hint', textContent: 'Pick a handle in the Data list to see everything in it.' }));
      $('ins-range').textContent = '';
      $('ins-agent').textContent = '';
      return;
    }
    const gen = this.gen;
    try {
      this.agentView ??= await this.sp.describe(info.name);
      if (this.mode === 'table') this.rows ??= (await this.sp.export(info.name, 'rows')) as Row[];
      else this.lines ??= splitLines((await this.sp.export(info.name, 'text')) as string);
    } catch (e) {
      if (gen !== this.gen) return;
      body.replaceChildren(el('pre', { className: 'raw', textContent: `error: ${(e as Error).message}` }));
      return;
    }
    if (gen !== this.gen) return;
    $('ins-agent').textContent = this.agentView;
    const q = $<HTMLInputElement>('ins-filter').value.trim().toLowerCase();
    if (this.mode === 'table') this.renderTable(info, this.rows!, q);
    else this.renderRaw(this.lines!, q);
  }

  private pager(total: number, pageSize: number, unit: string, all: number) {
    const pages = Math.max(1, Math.ceil(total / pageSize));
    this.page = Math.min(this.page, pages - 1);
    const start = this.page * pageSize;
    const end = Math.min(total, start + pageSize);
    $('ins-range').textContent = total === 0
      ? `no matching ${unit}${all ? ` (of ${all})` : ''}`
      : `${unit} ${start + 1}–${end} of ${total}${total !== all ? ` (filtered from ${all})` : ''}`;
    $<HTMLButtonElement>('ins-prev').disabled = this.page === 0;
    $<HTMLButtonElement>('ins-next').disabled = this.page >= pages - 1;
    return [start, end] as const;
  }

  private renderTable(info: HandleInfo, rows: Row[], q: string) {
    const types = new Map((info.columns ?? []).map((c) => [c.name, c.type]));
    const cols = info.columns?.map((c) => c.name) ?? columnsOf(rows);
    let idx = rows.map((_, i) => i);
    if (q) idx = idx.filter((i) => cols.some((c) => cellText(rows[i][c]).toLowerCase().includes(q)));
    if (this.sort) {
      const { col, dir } = this.sort;
      idx.sort((a, b) => dir * compare(rows[a][col], rows[b][col]) || a - b);
    }
    const [start, end] = this.pager(idx.length, PAGE_ROWS, 'rows', rows.length);

    const head = el('tr');
    head.append(el('th', { className: 'rn', textContent: '#' }));
    for (const c of cols) {
      const arrow = this.sort?.col === c ? (this.sort.dir === 1 ? ' ▲' : ' ▼') : '';
      const th = el('th', { textContent: c + arrow, title: 'Click to sort' });
      if (types.has(c)) th.append(el('span', { className: 'ctype', textContent: types.get(c)! }));
      th.onclick = () => {
        this.sort = this.sort?.col !== c ? { col: c, dir: 1 } : this.sort.dir === 1 ? { col: c, dir: -1 } : undefined;
        this.page = 0;
        this.render();
      };
      head.append(th);
    }
    const tbody = el('tbody');
    for (const i of idx.slice(start, end)) {
      const tr = el('tr');
      tr.append(el('td', { className: 'rn', textContent: String(i + 1) }));
      for (const c of cols) {
        const v = rows[i][c];
        const td = el('td');
        if (v === null || v === undefined) td.append(el('span', { className: 'null', textContent: 'null' }));
        else {
          td.textContent = cellText(v);
          if (typeof v === 'number' || typeof v === 'bigint') td.className = 'num';
          td.title = td.textContent.length > 60 ? td.textContent : '';
        }
        tr.append(td);
      }
      tbody.append(tr);
    }
    const table = el('table', { className: 'data' });
    table.append(el('thead'), tbody);
    table.tHead!.append(head);
    $('ins-body').replaceChildren(table);
  }

  private renderRaw(lines: string[], q: string) {
    let idx = lines.map((_, i) => i);
    if (q) idx = idx.filter((i) => lines[i].toLowerCase().includes(q));
    const [start, end] = this.pager(idx.length, PAGE_LINES, 'lines', lines.length);
    const width = `${String(lines.length).length}ch`;
    const pre = el('pre', { className: 'raw' });
    for (const i of idx.slice(start, end)) {
      const ln = el('span', { className: 'ln', textContent: String(i + 1) });
      ln.style.width = width;
      pre.append(ln, lines[i] + '\n');
    }
    $('ins-body').replaceChildren(pre);
    $('ins-body').scrollTop = 0;
  }

  private async download() {
    const info = this.info;
    if (!info) return;
    const asTable = this.mode === 'table';
    const text = (await this.sp.export(info.name, asTable ? 'csv' : 'text')) as string;
    const ext = asTable ? 'csv' : info.kind === 'json' ? 'json' : 'txt';
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: `${info.name}.${ext}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Union of keys across rows, in first-seen order. */
function columnsOf(rows: Row[]): string[] {
  const seen = new Set<string>();
  for (const r of rows.slice(0, 1000)) for (const k of Object.keys(r)) seen.add(k);
  return [...seen];
}
