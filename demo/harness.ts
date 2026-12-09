// Node-side plumbing shared by the CLI and the question runner: an engine loaded with the
// playground datasets, and chart rendering to SVG/PNG without a browser.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { Resvg } from '@resvg/resvg-js';
// @ts-ignore -- built output; run `npm run build` first.
import { createNodeEngine } from '../dist/node.js';
import { runChart, type ChartResult } from './charts/index.ts';
import { DATASETS } from './datasets/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function engineWithData() {
  const engine = await createNodeEngine();
  for (const d of DATASETS) {
    const text = readFileSync(path.join(here, 'datasets', 'data', d.file), 'utf8');
    const r = engine.load(d.handle, d.format === 'json' ? JSON.parse(text) : text, { format: d.format });
    if (!r.ok) throw new Error(`loading ${d.handle}: ${r.error}`);
  }
  return engine;
}

export async function renderChart(engine: any, tool: string, input: unknown): Promise<ChartResult> {
  const { document } = parseHTML('<!doctype html><html><body></body></html>');
  return runChart(tool, input, async (h) => engine.export(h, 'rows'), document as unknown as Document);
}

export function svgToPng(svg: string): Buffer {
  return new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' }, fitTo: { mode: 'zoom', value: 1.5 } }).render().asPng();
}
