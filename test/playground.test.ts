// The playground's chart tools, datasets and reference solutions, run in Node.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseHTML } from 'linkedom';
import { Resvg } from '@resvg/resvg-js';
import { createNodeEngine } from '../src/node.ts';
import type { Engine } from '../src/engine.ts';
import { formatResult } from '../src/tool.ts';
import type { RunRequest } from '../src/types.ts';
import { CHARTS, chartToolDefs, runChart } from '../demo/charts/index.ts';
import { DATASETS } from '../demo/datasets/index.ts';
import { QUESTIONS } from '../demo/questions.ts';

async function engineWithData(): Promise<Engine> {
  const e = await createNodeEngine();
  for (const d of DATASETS) {
    const text = readFileSync(new URL(`../demo/datasets/data/${d.file}`, import.meta.url), 'utf8');
    const r = e.load(d.handle, d.format === 'json' ? JSON.parse(text) : text, { format: d.format });
    if (!r.ok) throw new Error(`${d.handle}: ${r.error}`);
  }
  return e;
}

const doc = () => parseHTML('<!doctype html><html><body></body></html>').document as unknown as Document;
const chart = (e: Engine, name: string, input: unknown) => runChart(name, input, async (h) => e.export(h, 'rows') as Record<string, unknown>[], doc());

describe('chart tools', () => {
  it('has 24 tools with valid definitions', () => {
    expect(CHARTS).toHaveLength(24);
    expect(new Set(CHARTS.map((c) => c.name)).size).toBe(24);
    for (const t of chartToolDefs) {
      expect(t.name).toMatch(/^chart_[a-z_]+$/);
      for (const r of t.input_schema.required) expect(t.input_schema.properties).toHaveProperty(r);
    }
  });

  it('every chart is used by some reference solution', () => {
    const used = new Set(QUESTIONS.flatMap((q) => q.steps.map((s) => s.tool)));
    expect(CHARTS.map((c) => c.name).filter((n) => !used.has(n))).toEqual([]);
  });

  it('rejects bad input with errors an agent can act on', async () => {
    const e = await createNodeEngine();
    e.load('t', 'k,s,v\na,x,1\na,x,2\nb,y,3\n', { format: 'csv' });
    const dup = await chart(e, 'chart_stacked_bar', { data: 't', x: 'k', y: 'v', series: 's' });
    expect(dup.text).toMatch(/appear more than once.*\nhint: .*GROUP BY k, s/);
    const col = await chart(e, 'chart_stacked_bar', { data: 't', x: 'K', y: 'v' });
    expect(col.text).toMatch(/column "K" not found \(did you mean "k"\?\)\nhint: Columns are: "k", "s", "v"/);
    const param = await chart(e, 'chart_stacked_bar', { data: 't', x: 'k', y: 'v', colour: 's' });
    expect(param.text).toMatch(/unknown parameter "colour"/);
    const num = await chart(e, 'chart_histogram', { data: 't', value: 's' });
    expect(num.ok).toBe(false);
    const handle = await chart(e, 'chart_histogram', { data: 'nope', value: 's' });
    expect(handle.text).toMatch(/^error: data: /);
  });

  it('names missing required parameters and checks types and enums', async () => {
    const e = await createNodeEngine();
    e.load('t', 'k,v\na,1\nb,2\n', { format: 'csv' });
    const miss = await chart(e, 'chart_stacked_bar', { data: 't' });
    expect(miss.text).toMatch(/missing required parameters "x", "y"\nhint: chart_stacked_bar needs: data \(/);
    const type = await chart(e, 'chart_stacked_bar', { data: 't', x: 'k', y: 'v', normalize: 'yes' });
    expect(type.text).toMatch(/parameter "normalize" must be a boolean/);
    const en = await chart(e, 'chart_stacked_area', { data: 't', x: 'k', y: 'v', series: 'k', offset: 'sideways' });
    expect(en.text).toMatch(/parameter "offset" must be one of zero, expand, wiggle/);
    expect((await chart(e, 'chart_nope', {})).text).toMatch(/unknown chart tool/);
    expect((await chart(e, 'chart_histogram', [])).text).toMatch(/must be an object/);
  });

  it('hints at the reshaping a raw handle needs', async () => {
    const e = await createNodeEngine();
    e.load('log', 'GET /a 200\nGET /b 404\n', { format: 'text' });
    e.load('nested', [{ id: 1, obs: { t: 1 } }, { id: 2, obs: { t: 2 } }]);
    const wide = ['name', ...Array.from({ length: 24 }, (_, i) => `m${i}`)];
    e.load('wide', [wide.join(','), ['a', ...wide.slice(1).map(() => 1)].join(',')].join('\n') + '\n', { format: 'csv' });
    const text = await chart(e, 'chart_histogram', { data: 'log', value: 'ms' });
    expect(text.text).toMatch(/hint: This is a text handle .*regexp_extract/);
    const dotted = await chart(e, 'chart_histogram', { data: 'nested', value: 'obs.t' });
    expect(dotted.text).toMatch(/can't reach into nested fields\nhint: .*SELECT obs\.t AS t/);
    const nest = await chart(e, 'chart_histogram', { data: 'nested', value: 't' });
    expect(nest.text).toMatch(/"obs" hold nested objects/);
    const w = await chart(e, 'chart_multi_line', { data: 'wide', x: 'month', y: 'value' });
    expect(w.text).toMatch(/wide table: reshape it to long format with UNPIVOT/);
  });

  it('reports what it drew and notes surprises', async () => {
    const e = await createNodeEngine();
    e.load('t', [{ k: 'a', v: 1 }, { k: null, v: 2 }, { k: 'c', v: 3 }]);
    const nul = await chart(e, 'chart_stacked_bar', { data: 't', x: 'k', y: 'v' });
    expect(nul.ok).toBe(true);
    expect(nul.text).toMatch(/^ok: chart_stacked_bar drew .*The chart image follows\./);
    expect(nul.text).toMatch(/\nnote: x: 1 rows have a null k/);
    e.load('cells', [{ x: 'a', y: 'p', v: 1 }, { x: 'b', y: 'q', v: 2 }]);
    const hm = await chart(e, 'chart_heatmap', { data: 'cells', x: 'x', y: 'y', value: 'v' });
    expect(hm.text).toMatch(/note: 2 of 4 cells have no row/);
    e.load('flows', [{ s: 'a', t: 'a', v: 10 }, { s: 'a', t: 'b', v: 1 }, { s: 'b', t: 'a', v: 1 }]);
    const ch = await chart(e, 'chart_chord', { data: 'flows', source: 's', target: 't', value: 'v' });
    expect(ch.text).toMatch(/note: 83% of the flow is self-links/);
  });

  it('draws finite geometry that resvg can rasterize', async () => {
    const e = await createNodeEngine();
    e.load('t', 'k,s,v\na,x,1\na,y,2\nb,x,3\nb,y,0\n', { format: 'csv' });
    const r = await chart(e, 'chart_stacked_bar', { data: 't', x: 'k', y: 'v', series: 's' });
    if (!r.ok) throw new Error(r.text);
    expect(r.svg).not.toMatch(/NaN|undefined|Infinity/);
    const png = new Resvg(r.svg, { font: { loadSystemFonts: true } }).render().asPng();
    expect([...png.subarray(1, 4)].map((b) => String.fromCharCode(b)).join('')).toBe('PNG');
  });
});

describe('catalog', () => {
  it('every dataset file exists and is used by some question', () => {
    for (const d of DATASETS) expect(existsSync(new URL(`../demo/datasets/data/${d.file}`, import.meta.url)), d.file).toBe(true);
    const used = new Set(QUESTIONS.flatMap((q) => q.datasets));
    expect(DATASETS.map((d) => d.handle).filter((h) => !used.has(h))).toEqual([]);
  });

  it('questions are unique, name real datasets, and list the charts their solutions draw', () => {
    expect(new Set(QUESTIONS.map((q) => q.id)).size).toBe(QUESTIONS.length);
    const handles = new Set(DATASETS.map((d) => d.handle));
    for (const q of QUESTIONS) {
      for (const d of q.datasets) expect(handles.has(d), `${q.id}: ${d}`).toBe(true);
      const drawn = [...new Set(q.steps.map((s) => s.tool).filter((t) => t !== 'sandcast'))].sort();
      expect(drawn, q.id).toEqual([...new Set(q.charts)].sort());
      expect(q.dogfood.length, q.id).toBeGreaterThan(0);
    }
  });
});

describe('reference solutions', () => {
  for (const q of QUESTIONS) {
    it(`${q.id} runs and draws every chart`, async () => {
      const e = await engineWithData();
      expect(q.answer.length).toBeGreaterThan(50);
      for (const s of q.steps) {
        if (s.tool === 'sandcast') {
          const r = e.run(s.input as RunRequest);
          if (!r.ok) throw new Error(`${q.id}: ${formatResult(r)}`);
        } else {
          const r = await chart(e, s.tool, s.input);
          if (!r.ok) throw new Error(`${q.id} ${s.tool}: ${r.text}`);
          expect(r.svg).toMatch(/^<svg [^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
        }
      }
    }, 30_000);
  }
});

describe('datasets need transformation', () => {
  it('no reference chart works on the raw dataset', async () => {
    const e = await engineWithData();
    for (const q of QUESTIONS) {
      for (const s of q.steps) {
        if (s.tool === 'sandcast') continue;
        const tool = CHARTS.find((c) => c.name === s.tool)!;
        for (const raw of q.datasets) {
          const input = { ...s.input, ...Object.fromEntries(tool.handles.filter((h) => h in s.input).map((h) => [h, raw])) };
          const r = await chart(e, s.tool, input);
          expect(r.ok, `${q.id}: ${s.tool} on raw ${raw}`).toBe(false);
        }
      }
    }
  }, 60_000);
});
