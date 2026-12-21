// The chart tools: 24 charts modeled on the d3 gallery, each an agent tool that draws one
// sandcast handle (or two, for graphs). The agent shapes data with sandcast, then calls a chart.
import { ChartError, pendingNotes, type ChartTool, type Row } from './core.ts';
import { divergingStackedBar, groupedBar, marimekko, stackedBar } from './bars.ts';
import { bump, calendar, candlestick, difference, horizon, indexChart, multiLine, stackedArea } from './time.ts';
import { beeswarm, boxPlot, heatmap, histogram, ridgeline } from './dist.ts';
import { connectedScatter, parallelCoordinates, splom } from './multi.ts';
import { chord, forceGraph, sankey, treemap } from './network.ts';

export { ChartError, type ChartTool, type Row };

/** The chart tools grouped by the kind of question they answer, for the playground's picker. */
export const CHART_GROUPS: { label: string; charts: ChartTool[] }[] = [
  { label: 'Compare categories', charts: [stackedBar, groupedBar, divergingStackedBar, marimekko] },
  { label: 'Change over time', charts: [multiLine, stackedArea, indexChart, difference, horizon, candlestick, calendar, bump] },
  { label: 'Distributions', charts: [heatmap, histogram, boxPlot, beeswarm, ridgeline] },
  { label: 'Many variables', charts: [splom, connectedScatter, parallelCoordinates] },
  { label: 'Hierarchies and networks', charts: [treemap, sankey, chord, forceGraph] },
];

export const CHARTS: ChartTool[] = CHART_GROUPS.flatMap((g) => g.charts);

const byName = new Map(CHARTS.map((c) => [c.name, c]));

export const isChartTool = (name: string) => byName.has(name);

/** Tool definitions in the shape the Anthropic Messages API expects. */
export const chartToolDefs = CHARTS.map((c) => ({
  name: c.name,
  description: `${c.description} The chart is returned as an image. (Based on the d3 gallery's ${c.title}.)`,
  input_schema: {
    type: 'object' as const,
    properties: Object.fromEntries(Object.entries(c.params).map(([k, p]) => [k, { ...p }])),
    required: c.required,
    additionalProperties: false,
  },
}));

export type ChartResult =
  | { ok: true; svg: string; text: string }
  | { ok: false; text: string };

/**
 * Validate tool input, fetch the handles it names, and render. `fetchRows` returns a handle's
 * rows (e.g. `sandcast.export(name, 'rows')`) and should throw for unknown handles.
 */
export async function runChart(name: string, input: unknown, fetchRows: (handle: string) => Promise<Row[]>, doc: Document): Promise<ChartResult> {
  const tool = byName.get(name);
  if (!tool) return { ok: false, text: `error: unknown chart tool ${JSON.stringify(name)}` };
  try {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new ChartError('tool input must be an object');
    const o = input as Record<string, any>;
    const unknown = Object.keys(o).filter((k) => !(k in tool.params));
    if (unknown.length) throw new ChartError(`unknown parameter${unknown.length > 1 ? 's' : ''} ${unknown.map((u) => JSON.stringify(u)).join(', ')}`, `${tool.name} takes: ${Object.keys(tool.params).join(', ')}.`);
    const missing = tool.required.filter((k) => o[k] === undefined);
    if (missing.length) throw new ChartError(`missing required parameter${missing.length > 1 ? 's' : ''} ${missing.map((u) => JSON.stringify(u)).join(', ')}`, `${tool.name} needs: ${tool.required.map((k) => `${k} (${tool.params[k].description})`).join('; ')}`);
    for (const [k, p] of Object.entries(tool.params)) {
      const v = o[k];
      if (v === undefined) continue;
      const ok = p.type === 'array' ? Array.isArray(v) : typeof v === p.type;
      if (!ok) throw new ChartError(`parameter "${k}" must be ${p.type === 'array' ? 'an array of strings' : `a ${p.type}`}`);
      if (p.enum && !p.enum.includes(v)) throw new ChartError(`parameter "${k}" must be one of ${p.enum.join(', ')}`);
    }
    const data: Record<string, Row[]> = {};
    for (const h of tool.handles) {
      if (o[h] === undefined) continue;
      try {
        data[h] = await fetchRows(o[h]);
      } catch (e) {
        throw new ChartError(`${h}: ${(e as Error).message}`, 'Pass the name of a sandcast handle (see ls).');
      }
    }
    pendingNotes.length = 0;
    const r = tool.render(o, data, doc);
    const svg = r.svg.outerHTML;
    const lines = [`ok: ${tool.name} drew ${r.summary}. The chart image follows.`, ...[...new Set([...(r.notes ?? []), ...pendingNotes])].map((n) => `note: ${n}`)];
    return { ok: true, svg, text: lines.join('\n') };
  } catch (e) {
    if (e instanceof ChartError) return { ok: false, text: `error: ${e.message}${e.hint ? `\nhint: ${e.hint}` : ''}` };
    return { ok: false, text: `error: chart failed: ${(e as Error)?.message ?? String(e)}` };
  }
}
