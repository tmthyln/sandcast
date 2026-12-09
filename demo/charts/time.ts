import * as d3 from 'd3';
import {
  type ChartTool, type Row, ChartError, INK, MAX_SERIES, OTHER, SERIES, DIV_NEG, DIV_POS, cap, colorMap, dates, distinct, fmt, frame,
  key, labels, numbers, rowsOf, str, strs, timeOrLinear, tip, unique, xAxis, yAxis, axisValues, seqInterp, divInterp, clipLabel, logDomain, ZERO,
} from './core.ts';

const TITLE = { type: 'string', description: 'Chart title.' } as const;

interface Pt { x: Date | number; y: number; s: string }

/** Long-format time series: x (date or number), y, optional series. One row per (series, x). */
function series(input: Record<string, any>, rows: Row[], o: { y?: string; allowNull?: boolean } = {}) {
  const xc = str(input, 'x'), yc = str(input, o.y ?? 'y'), sc = input.series === undefined ? undefined : str(input, 'series');
  const { values: xv, time } = axisValues(rows, xc, 'x');
  const { values: yv, nulls } = numbers(rows, yc, o.y ?? 'y');
  const sv = sc ? labels(rows, sc, 'series') : rows.map(() => yc);
  unique(xv.map((x, i) => key(sv[i], +x)), sc ? 'series / x pairs' : 'x values', sc ? [sc, xc] : [xc]);
  const pts: Pt[] = [];
  xv.forEach((x, i) => { if (yv[i] !== null) pts.push({ x, y: yv[i]!, s: sv[i] }); });
  const groups = d3.group(pts.sort((a, b) => +a.x - +b.x), (p) => p.s);
  return { xc, yc, sc, time, groups, names: [...groups.keys()], nulls };
}

const tsParams = {
  data: { type: 'string', description: 'Handle in long format: one row per (series, x) with a numeric y.' },
  x: { type: 'string', description: 'Column for the x axis: ISO dates (YYYY-MM-DD[ HH:MM:SS]) or numbers.' },
  y: { type: 'string', description: 'Numeric column.' },
  series: { type: 'string', description: 'Column naming each series. Omit for a single series.' },
} as const;

const timeFmt = (time: boolean) => (time ? null : (v: number) => String(v));

export const multiLine: ChartTool = {
  name: 'chart_multi_line',
  title: 'Multi-line chart',
  gallery: 'https://observablehq.com/@d3/multi-line-chart/2',
  description: `Lines over time, one per series, with end labels. Up to ${MAX_SERIES} series are colored; with more (up to 60) all lines are gray except the ones named in highlight. One row per (series, x); the chart does not aggregate.`,
  params: {
    ...tsParams,
    highlight: { type: 'array', items: { type: 'string' }, description: `Series to color when there are more than ${MAX_SERIES} (at most ${MAX_SERIES}).` },
    log: { type: 'boolean', description: 'Logarithmic y axis (positive values only).' },
    zero: { type: 'boolean', description: 'Start the y axis at zero (default false).' },
    title: TITLE,
  },
  required: ['data', 'x', 'y'],
  handles: ['data'],
  render(input, data, doc) {
    const s = series(input, rowsOf(data, 'data'));
    cap(s.names.length, 60, 'series', 'Filter to the series you care about first.');
    const hl = strs(input, 'highlight');
    if (hl) {
      cap(hl.length, MAX_SERIES, 'highlighted series', 'Highlight fewer.');
      const missing = hl.filter((h) => !s.names.includes(h));
      if (missing.length) throw new ChartError(`highlight: ${missing.map((m) => JSON.stringify(m)).join(', ')} not found`, `Series: ${s.names.slice(0, 40).join(', ')}`);
    }
    const colored = hl ?? (s.names.length <= MAX_SERIES ? s.names : []);
    const color = colorMap(colored);
    const colorOf = (n: string) => (colored.includes(n) ? color(n) : OTHER);
    const f = frame(doc, { title: input.title, legend: s.names.length > 1 ? colored.map((n) => ({ name: n, color: color(n) })) : undefined, margin: { right: 130 } });
    const all = [...s.groups.values()].flat();
    const xs = timeOrLinear(s.time).domain(d3.extent(all, (p) => p.x) as any).range([0, f.w]);
    const ext = d3.extent(all, (p) => p.y) as [number, number];
    if (input.log && ext[0] <= 0) throw new ChartError('log scale needs positive y values');
    const ys = input.log ? d3.scaleLog(logDomain(ext), [f.h, 0]) : d3.scaleLinear(input.zero ? [Math.min(0, ext[0]), ext[1]] : ext, [f.h, 0]).nice();
    xAxis(f, xs, { format: timeFmt(s.time) });
    yAxis(f, ys, { format: (v: number) => fmt(v), label: s.yc });
    const line = d3.line<Pt>().x((p) => xs(p.x as any)).y((p) => ys(p.y));
    const order = [...s.names].sort((a, b) => Number(colored.includes(a)) - Number(colored.includes(b)));
    for (const n of order) {
      const pts = s.groups.get(n)!;
      const p = f.g.append('path').datum(pts).attr('fill', 'none').attr('stroke', colorOf(n)).attr('stroke-width', colored.includes(n) ? 2 : 1.2).attr('d', line);
      tip(p, () => n);
    }
    // End labels, nudged apart.
    const ends = s.names.filter((n) => colored.includes(n) || s.names.length <= 20).map((n) => {
      const pts = s.groups.get(n)!;
      return { n, y: ys(pts[pts.length - 1].y), x: xs(pts[pts.length - 1].x as any) };
    }).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 12) ends[i].y = ends[i - 1].y + 12;
    for (const e of ends) f.g.append('text').attr('x', e.x + 5).attr('y', e.y).attr('dy', '0.35em').attr('fill', INK.secondary).attr('font-size', 10).text(clipLabel(e.n, 20));
    return { svg: f.svg.node()!, summary: `${s.names.length} series, ${all.length} points${s.nulls ? ` (${s.nulls} null y skipped)` : ''}` };
  },
};

export const stackedArea: ChartTool = {
  name: 'chart_stacked_area',
  title: 'Stacked area chart / streamgraph',
  gallery: 'https://observablehq.com/@d3/stacked-area-chart/2',
  description: `Stacked areas over time, one layer per series. offset "zero" stacks totals, "expand" shows shares (100%), "wiggle" draws a streamgraph (https://observablehq.com/@d3/streamgraph/2). Missing (series, x) points count as 0. With more than ${MAX_SERIES} series the smallest are folded into "Other". y must be non-negative.`,
  params: {
    ...tsParams,
    offset: { type: 'string', enum: ['zero', 'expand', 'wiggle'], description: 'Stack baseline (default zero).' },
    title: TITLE,
  },
  required: ['data', 'x', 'y', 'series'],
  handles: ['data'],
  render(input, data, doc) {
    const s = series(input, rowsOf(data, 'data'));
    const all = [...s.groups.values()].flat();
    if (all.some((p) => p.y < 0)) throw new ChartError('stacked areas need non-negative y values');
    const totals = new Map(s.names.map((n) => [n, d3.sum(s.groups.get(n)!, (p) => p.y)]));
    let names = [...s.names].sort((a, b) => totals.get(b)! - totals.get(a)!);
    const notes: string[] = [];
    let fold = new Set<string>();
    if (names.length > MAX_SERIES) {
      fold = new Set(names.slice(MAX_SERIES - 1));
      notes.push(`${fold.size} smallest series folded into "Other": ${[...fold].join(', ')}`);
      names = [...names.slice(0, MAX_SERIES - 1), 'Other'];
    }
    const xKeys = [...new Set(all.map((p) => +p.x))].sort((a, b) => a - b);
    const table = new Map<number, Record<string, number>>(xKeys.map((x) => [x, Object.fromEntries(names.map((n) => [n, 0]))]));
    for (const p of all) table.get(+p.x)![fold.has(p.s) ? 'Other' : p.s] += p.y;
    const offset = input.offset === 'expand' ? d3.stackOffsetExpand : input.offset === 'wiggle' ? d3.stackOffsetWiggle : d3.stackOffsetNone;
    const stacked = d3.stack<number>().keys(names).value((x, n) => table.get(x)![n]).offset(offset).order(input.offset === 'wiggle' ? d3.stackOrderInsideOut : d3.stackOrderNone)(xKeys);
    const color = (n: string) => (n === 'Other' && fold.size ? OTHER : SERIES[names.indexOf(n)]);
    const f = frame(doc, { title: input.title, legend: names.map((n) => ({ name: n, color: color(n) })) });
    const xs = timeOrLinear(s.time).domain(d3.extent(xKeys) as any).range([0, f.w]);
    const ys = d3.scaleLinear([d3.min(stacked, (l) => d3.min(l, (d) => d[0]))!, d3.max(stacked, (l) => d3.max(l, (d) => d[1]))!], [f.h, 0]);
    if (input.offset !== 'wiggle') ys.nice();
    const xv = (x: number) => xs((s.time ? new Date(x) : x) as any);
    const area = d3.area<any>().x((d) => xv(d.data)).y0((d) => ys(d[0])).y1((d) => ys(d[1]));
    for (const l of stacked) {
      const p = f.g.append('path').datum(l).attr('fill', color(l.key)).attr('stroke', INK.surface).attr('stroke-width', 0.75).attr('d', area);
      tip(p, () => l.key);
    }
    xAxis(f, xs, { format: timeFmt(s.time) });
    if (input.offset !== 'wiggle') yAxis(f, ys, { format: input.offset === 'expand' ? d3.format('.0%') : (v: number) => fmt(v), label: s.yc });
    return { svg: f.svg.node()!, summary: `${names.length} layers over ${xKeys.length} x values (${input.offset ?? 'zero'} offset)`, notes };
  },
};

export const difference: ChartTool = {
  name: 'chart_difference',
  title: 'Difference chart',
  gallery: 'https://observablehq.com/@d3/difference-chart/2',
  description: 'Two series against a shared x, with the area between them shaded by which one is higher (blue where a > b, red where b > a). Takes wide data: one row per x with two numeric columns a and b.',
  params: {
    data: { type: 'string', description: 'Handle with one row per x and two numeric columns to compare.' },
    x: { type: 'string', description: 'Column for the x axis: ISO dates or numbers.' },
    a: { type: 'string', description: 'Numeric column for the first series (blue when higher).' },
    b: { type: 'string', description: 'Numeric column for the second series (red when higher).' },
    title: TITLE,
  },
  required: ['data', 'x', 'a', 'b'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const xc = str(input, 'x'), ac = str(input, 'a'), bc = str(input, 'b');
    const { values: xv, time } = axisValues(rows, xc, 'x');
    unique(xv.map((x) => String(+x)), 'x values', [xc]);
    const av = numbers(rows, ac, 'a').values, bv = numbers(rows, bc, 'b').values;
    const pts = xv.map((x, i) => ({ x, a: av[i], b: bv[i] })).filter((p) => p.a !== null && p.b !== null).sort((p, q) => +p.x - +q.x) as { x: any; a: number; b: number }[];
    if (pts.length < 2) throw new ChartError('need at least 2 rows where both a and b are present');
    const f = frame(doc, { title: input.title, legend: [{ name: `${ac} higher`, color: DIV_POS[1] }, { name: `${bc} higher`, color: DIV_NEG[2] }] });
    const xs = timeOrLinear(time).domain(d3.extent(pts, (p) => p.x) as any).range([0, f.w]);
    const ys = d3.scaleLinear(d3.extent(pts.flatMap((p) => [p.a, p.b])) as [number, number], [f.h, 0]).nice();
    const id = `clip${Math.random().toString(36).slice(2, 8)}`;
    const defs = f.g.append('defs');
    defs.append('clipPath').attr('id', `${id}a`).append('path').datum(pts).attr('d', d3.area<any>().x((p) => xs(p.x)).y0(0).y1((p) => ys(p.a)));
    defs.append('clipPath').attr('id', `${id}b`).append('path').datum(pts).attr('d', d3.area<any>().x((p) => xs(p.x)).y0(f.h).y1((p) => ys(p.a)));
    f.g.append('path').datum(pts).attr('clip-path', `url(#${id}b)`).attr('fill', DIV_POS[1]).attr('fill-opacity', 0.55).attr('d', d3.area<any>().x((p) => xs(p.x)).y0(0).y1((p) => ys(p.b)));
    f.g.append('path').datum(pts).attr('clip-path', `url(#${id}a)`).attr('fill', DIV_NEG[2]).attr('fill-opacity', 0.55).attr('d', d3.area<any>().x((p) => xs(p.x)).y0(f.h).y1((p) => ys(p.b)));
    f.g.append('path').datum(pts).attr('fill', 'none').attr('stroke', INK.primary).attr('stroke-width', 1.4).attr('d', d3.line<any>().x((p) => xs(p.x)).y((p) => ys(p.a)));
    f.g.append('path').datum(pts).attr('fill', 'none').attr('stroke', INK.secondary).attr('stroke-width', 1).attr('stroke-dasharray', '3,2').attr('d', d3.line<any>().x((p) => xs(p.x)).y((p) => ys(p.b)));
    xAxis(f, xs, { format: timeFmt(time) });
    yAxis(f, ys, { format: (v: number) => fmt(v) });
    const above = pts.filter((p) => p.a > p.b).length;
    return { svg: f.svg.node()!, summary: `${pts.length} x values; solid line = ${ac}, dashed = ${bc}; ${ac} higher at ${above} of them` };
  },
};

export const candlestick: ChartTool = {
  name: 'chart_candlestick',
  title: 'Candlestick chart',
  gallery: 'https://observablehq.com/@d3/candlestick-chart/2',
  description: 'Daily (or other period) open/high/low/close candles for one instrument: blue when close > open, red when close < open, wicks spanning low–high. One row per period with numeric open, high, low and close; at most 400 periods.',
  params: {
    data: { type: 'string', description: 'Handle with one row per period.' },
    date: { type: 'string', description: 'Column with ISO dates (or timestamps) for each period.' },
    open: { type: 'string', description: 'Numeric column.' },
    high: { type: 'string', description: 'Numeric column.' },
    low: { type: 'string', description: 'Numeric column.' },
    close: { type: 'string', description: 'Numeric column.' },
    title: TITLE,
  },
  required: ['data', 'date', 'open', 'high', 'low', 'close'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const dc = str(input, 'date');
    const ds = dates(rows, dc, 'date');
    unique(ds.map((d) => d.toISOString()), 'dates', [dc]);
    cap(rows.length, 400, 'periods', 'Filter to one instrument and a shorter range, or use weekly candles.');
    const [o, h, l, c] = (['open', 'high', 'low', 'close'] as const).map((k) => numbers(rows, str(input, k), k).values);
    const pts = ds.map((d, i) => ({ d, o: o[i]!, h: h[i]!, l: l[i]!, c: c[i]! })).sort((a, b) => +a.d - +b.d);
    const bad = pts.filter((p) => [p.o, p.h, p.l, p.c].some((v) => v === null) || p.h < Math.max(p.o, p.c) - 1e-9 || p.l > Math.min(p.o, p.c) + 1e-9);
    if (bad.length) throw new ChartError(`${bad.length} candles are inconsistent (high must be ≥ open and close, low ≤ open and close), e.g. ${bad[0].d.toISOString().slice(0, 10)}`, 'Check the aggregation: open = first price, close = last price (by time), high = max, low = min, within each period. In DuckDB: arg_min(price, ts), arg_max(price, ts), max(price), min(price).');
    const f = frame(doc, { title: input.title, legend: [{ name: 'close > open', color: DIV_POS[1] }, { name: 'close < open', color: DIV_NEG[2] }] });
    const xs = d3.scaleBand(pts.map((p) => p.d.toISOString()), [0, f.w]).padding(0.25);
    const ys = d3.scaleLinear([d3.min(pts, (p) => p.l)!, d3.max(pts, (p) => p.h)!], [f.h, 0]).nice();
    yAxis(f, ys, { format: (v: number) => fmt(v) });
    const step = Math.ceil(pts.length / 10);
    xAxis(f, xs, { format: (v: string) => v.slice(5, 10) }).selectAll('.tick').filter((_, i) => i % step !== 0).remove();
    const g = f.g.append('g').selectAll('g').data(pts).join('g').attr('transform', (p) => `translate(${xs(p.d.toISOString())! + xs.bandwidth() / 2},0)`);
    const col = (p: typeof pts[0]) => (p.c > p.o ? DIV_POS[1] : p.c < p.o ? DIV_NEG[2] : INK.muted);
    g.append('line').attr('y1', (p) => ys(p.l)).attr('y2', (p) => ys(p.h)).attr('stroke', col);
    g.append('rect').attr('x', -xs.bandwidth() / 2).attr('width', xs.bandwidth()).attr('y', (p) => ys(Math.max(p.o, p.c))).attr('height', (p) => Math.max(1, Math.abs(ys(p.o) - ys(p.c)))).attr('fill', col);
    tip(g, (p) => `${p.d.toISOString().slice(0, 10)}\nO ${p.o} H ${p.h} L ${p.l} C ${p.c}`);
    return { svg: f.svg.node()!, summary: `${pts.length} candles from ${pts[0].d.toISOString().slice(0, 10)} to ${pts[pts.length - 1].d.toISOString().slice(0, 10)}` };
  },
};

export const indexChart: ChartTool = {
  name: 'chart_index',
  title: 'Index chart',
  gallery: 'https://observablehq.com/@d3/index-chart/2',
  description: `Lines of each series' value relative to its value on a base x (shown as ×1.0 on a log scale), to compare growth regardless of scale. One row per (series, x) with positive y; at most ${MAX_SERIES} series. Each series must have a value at the base x.`,
  params: {
    ...tsParams,
    base: { type: 'string', description: 'x value to index to (an ISO date or number, as text). Default: the earliest x.' },
    title: TITLE,
  },
  required: ['data', 'x', 'y', 'series'],
  handles: ['data'],
  render(input, data, doc) {
    const s = series(input, rowsOf(data, 'data'));
    cap(s.names.length, MAX_SERIES, 'series', 'Filter to fewer series.');
    const all = [...s.groups.values()].flat();
    const baseX = input.base === undefined ? d3.min(all, (p) => +p.x)! : s.time ? +new Date(String(input.base).length === 10 ? `${input.base}T00:00:00Z` : input.base) : Number(input.base);
    if (Number.isNaN(baseX)) throw new ChartError(`base ${JSON.stringify(input.base)} is not a valid ${s.time ? 'date' : 'number'}`);
    const indexed = new Map<string, Pt[]>();
    for (const n of s.names) {
      const pts = s.groups.get(n)!;
      const b = pts.find((p) => +p.x === baseX);
      if (!b) throw new ChartError(`series ${JSON.stringify(n)} has no value at the base x`, 'Choose a base where every series has a value, or fill/filter in sandcast first.');
      if (b.y <= 0 || pts.some((p) => p.y <= 0)) throw new ChartError(`series ${JSON.stringify(n)} has non-positive values`, 'Index charts need positive values (e.g. prices).');
      indexed.set(n, pts.map((p) => ({ ...p, y: p.y / b.y })));
    }
    const color = colorMap(s.names);
    const f = frame(doc, { title: input.title, legend: s.names.map((n) => ({ name: n, color: color(n) })), margin: { right: 90 } });
    const pts = [...indexed.values()].flat();
    const xs = timeOrLinear(s.time).domain(d3.extent(pts, (p) => p.x) as any).range([0, f.w]);
    const ys = d3.scaleLog(logDomain(d3.extent(pts, (p) => p.y) as [number, number]), [f.h, 0]);
    xAxis(f, xs, { format: timeFmt(s.time) });
    yAxis(f, ys, { format: (v: number) => `×${d3.format('.2~f')(v)}`, ticks: 8 });
    f.g.append('line').attr('x2', f.w).attr('y1', ys(1)).attr('y2', ys(1)).attr('stroke', INK.primary).attr('stroke-dasharray', '2,2');
    f.g.append('line').attr('x1', xs(baseX as any)).attr('x2', xs(baseX as any)).attr('y2', f.h).attr('stroke', INK.muted);
    for (const [n, p] of indexed) {
      f.g.append('path').datum(p).attr('fill', 'none').attr('stroke', color(n)).attr('stroke-width', 2).attr('d', d3.line<Pt>().x((q) => xs(q.x as any)).y((q) => ys(q.y)));
      const last = p[p.length - 1];
      f.g.append('text').attr('x', xs(last.x as any) + 5).attr('y', ys(last.y)).attr('dy', '0.35em').attr('fill', INK.secondary).text(`${clipLabel(n, 10)} ×${d3.format('.2f')(last.y)}`);
    }
    return { svg: f.svg.node()!, summary: `${s.names.length} series indexed to x = ${s.time ? new Date(baseX).toISOString().slice(0, 10) : baseX}` };
  },
};

export const horizon: ChartTool = {
  name: 'chart_horizon',
  title: 'Horizon chart',
  gallery: 'https://observablehq.com/@d3/horizon/2',
  description: 'Many time series as compact rows: each row folds its values into stacked color bands (darker = higher; with negative values, red bands below zero), all rows on one shared scale. Good for 5–40 series. One row per (series, x).',
  params: {
    ...tsParams,
    bands: { type: 'number', description: 'Number of bands (default 4).' },
    title: TITLE,
  },
  required: ['data', 'x', 'y', 'series'],
  handles: ['data'],
  render(input, data, doc) {
    const s = series(input, rowsOf(data, 'data'));
    cap(s.names.length, 40, 'series', 'Filter to fewer series.');
    const bands = Math.max(1, Math.min(6, Math.round(input.bands ?? 4)));
    const rowH = Math.max(18, Math.min(40, Math.floor(380 / s.names.length)));
    const f = frame(doc, { title: input.title, height: 80 + s.names.length * (rowH + 1) + 30, margin: { left: 170 } });
    const all = [...s.groups.values()].flat();
    const xs = timeOrLinear(s.time).domain(d3.extent(all, (p) => p.x) as any).range([0, f.w]);
    const max = d3.max(all, (p) => Math.abs(p.y))!;
    const ys = d3.scaleLinear([0, max / bands], [rowH, 0]);
    const pos = d3.quantize(seqInterp, bands + 1).slice(1), neg = d3.quantize((t) => divInterp(0.5 - t / 2), bands + 1).slice(1);
    s.names.forEach((n, i) => {
      const pts = s.groups.get(n)!;
      const g = f.g.append('g').attr('transform', `translate(0,${i * (rowH + 1)})`);
      const id = `h${i}${Math.random().toString(36).slice(2, 6)}`;
      g.append('clipPath').attr('id', id).append('rect').attr('width', f.w).attr('height', rowH);
      const area = (sign: number) => d3.area<Pt>().curve(d3.curveStep).x((p) => xs(p.x as any)).y0(rowH).y1((p) => ys(Math.max(0, sign * p.y)));
      // The clip must sit on an untransformed parent: clip paths use the referencing element's coordinates.
      const clipped = g.append('g').attr('clip-path', `url(#${id})`);
      for (let b = 0; b < bands; b++) {
        clipped.append('path').datum(pts).attr('fill', pos[b]).attr('transform', `translate(0,${b * rowH})`).attr('d', area(1));
        if (pts.some((p) => p.y < 0)) clipped.append('path').datum(pts).attr('fill', neg[b]).attr('transform', `translate(0,${b * rowH})`).attr('d', area(-1));
      }
      g.append('text').attr('x', -6).attr('y', rowH / 2).attr('dy', '0.35em').attr('text-anchor', 'end').attr('fill', INK.secondary).text(clipLabel(n, 26));
    });
    const ax = f.g.append('g').attr('transform', `translate(0,${s.names.length * (rowH + 1)})`).call((d3.axisBottom(xs as any) as any).ticks(f.w / 90).tickFormat(timeFmt(s.time)));
    ax.select('.domain').remove();
    f.svg.append('text').attr('x', f.width - 16).attr('y', f.margin.top - 8).attr('text-anchor', 'end').attr('fill', INK.secondary).attr('font-size', 10)
      .text(`each band = ${fmt(max / bands)} of ${s.yc}; ${bands} bands`);
    return { svg: f.svg.node()!, summary: `${s.names.length} horizon rows, shared scale with band size ${fmt(max / bands)}` };
  },
};

export const calendar: ChartTool = {
  name: 'chart_calendar',
  title: 'Calendar heatmap',
  gallery: 'https://observablehq.com/@d3/calendar/2',
  description: 'One cell per day, laid out as weeks (columns) × weekdays (rows, Monday at top), one band per year, colored by value (exact zeros are gray when the minimum is 0). Shows weekly and seasonal patterns and individual days. One row per date; at most 6 years.',
  params: {
    data: { type: 'string', description: 'Handle with one row per day.' },
    date: { type: 'string', description: 'Column with ISO dates.' },
    value: { type: 'string', description: 'Numeric column to color by.' },
    diverging: { type: 'boolean', description: 'Center colors on zero (red negative, blue positive) instead of light→dark.' },
    title: TITLE,
  },
  required: ['data', 'date', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const dc = str(input, 'date'), vc = str(input, 'value');
    const ds = dates(rows, dc, 'date');
    unique(ds.map((d) => d.toISOString().slice(0, 10)), 'dates', [dc]);
    const { values } = numbers(rows, vc, 'value');
    const pts = ds.map((d, i) => ({ d, v: values[i] })).filter((p) => p.v !== null) as { d: Date; v: number }[];
    const years = [...new Set(pts.map((p) => p.d.getUTCFullYear()))].sort();
    cap(years.length, 6, 'years', 'Filter to at most 6 years.');
    const cell = 13, yearH = cell * 7 + 26;
    const f = frame(doc, { title: input.title, width: 53 * cell + 90, height: 90 + years.length * yearH + 30, margin: { left: 50, right: 20, top: 30 } });
    const ext = d3.extent(pts, (p) => p.v) as [number, number];
    const m = Math.max(Math.abs(ext[0]), Math.abs(ext[1]));
    // With a zero floor (e.g. rainfall, counts), zero days are neutral so "none" reads apart from "a little".
    const zeroFloor = !input.diverging && ext[0] === 0;
    const color = input.diverging ? (v: number) => divInterp(0.5 + v / (2 * m || 1))
      : zeroFloor ? (v: number) => (v === 0 ? ZERO : seqInterp(0.12 + 0.88 * (v / (ext[1] || 1))))
      : (v: number) => seqInterp((v - ext[0]) / (ext[1] - ext[0] || 1));
    years.forEach((y, yi) => {
      const g = f.g.append('g').attr('transform', `translate(0,${yi * yearH})`);
      g.append('text').attr('x', -8).attr('y', -6).attr('font-weight', 600).attr('text-anchor', 'end').text(y);
      // Rows run Monday (top) to Sunday; label Mon, Wed, Fri, Sun.
      ['Mon', 'Wed', 'Fri', 'Sun'].forEach((d, i) => g.append('text').attr('x', -8).attr('y', (i * 2 + 0.75) * cell).attr('text-anchor', 'end').attr('fill', INK.muted).attr('font-size', 9).text(d));
      const start = d3.utcYear(new Date(Date.UTC(y, 0, 1)));
      const ps = pts.filter((p) => p.d.getUTCFullYear() === y);
      const wd = (d: Date) => (d.getUTCDay() + 6) % 7;
      const wk = (d: Date) => d3.utcMonday.count(d3.utcMonday.floor(start), d);
      const r = g.selectAll('rect').data(ps).join('rect').attr('width', cell - 1.5).attr('height', cell - 1.5)
        .attr('x', (p) => wk(p.d) * cell).attr('y', (p) => wd(p.d) * cell).attr('rx', 2).attr('fill', (p) => color(p.v));
      tip(r, (p) => `${p.d.toISOString().slice(0, 10)}: ${fmt(p.v)}`);
      for (const mo of d3.utcMonths(start, d3.utcYear.offset(start, 1))) {
        g.append('text').attr('x', wk(mo) * cell).attr('y', 7 * cell + 11).attr('fill', INK.secondary).attr('font-size', 9.5).text(d3.utcFormat('%b')(mo));
      }
    });
    // Color key.
    const kg = f.svg.append('g').attr('transform', `translate(${f.width - 230},${f.margin.top - 30})`);
    d3.range(10).forEach((i) => kg.append('rect').attr('x', 60 + i * 14).attr('width', 14).attr('height', 9).attr('fill', input.diverging ? divInterp(i / 9) : seqInterp(i / 9)));
    kg.append('text').attr('x', 54).attr('y', 8).attr('text-anchor', 'end').attr('font-size', 9.5).attr('fill', INK.secondary).text(fmt(input.diverging ? -m : ext[0]));
    if (zeroFloor) {
      kg.append('rect').attr('x', 0).attr('width', 12).attr('height', 9).attr('fill', ZERO).attr('stroke', INK.grid);
      kg.append('text').attr('x', 16).attr('y', 8).attr('font-size', 9.5).attr('fill', INK.secondary).text('0');
      kg.select('text').text('>0');
    }
    kg.append('text').attr('x', 60 + 144).attr('y', 8).attr('font-size', 9.5).attr('fill', INK.secondary).text(fmt(input.diverging ? m : ext[1]));
    return { svg: f.svg.node()!, summary: `${pts.length} days across ${years.join(', ')}; ${vc} from ${fmt(ext[0])} to ${fmt(ext[1])}` };
  },
};

export const bump: ChartTool = {
  name: 'chart_bump',
  title: 'Bump chart',
  gallery: 'https://observablehq.com/@d3/bump-chart',
  description: 'Rankings over time: one line per series through its rank (1 = top) at each x, labeled at both ends, to show how positions change. Give precomputed ranks: one row per (series, x) with an integer rank, unique within each x. At most 20 series; up to 8 can be highlighted in color.',
  params: {
    data: { type: 'string', description: 'Handle with one row per (series, x) and a rank.' },
    x: { type: 'string', description: 'Column for the time steps (dates, numbers or ordered labels).' },
    series: { type: 'string', description: 'Column naming each line.' },
    rank: { type: 'string', description: 'Integer rank column, 1 = top.' },
    highlight: { type: 'array', items: { type: 'string' }, description: 'Series to color (default: all, if 8 or fewer).' },
    title: TITLE,
  },
  required: ['data', 'x', 'series', 'rank'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const xc = str(input, 'x'), sc = str(input, 'series'), rc = str(input, 'rank');
    const xl = labels(rows, xc, 'x'), sl = labels(rows, sc, 'series');
    const { values: rv } = numbers(rows, rc, 'rank');
    if (rv.some((r) => r === null || !Number.isInteger(r) || r < 1)) throw new ChartError('rank must be positive integers (1 = top)', 'Compute it with a window function, e.g. rank() OVER (PARTITION BY year ORDER BY value DESC).');
    unique(sl.map((s, i) => key(s, xl[i])), 'series / x pairs', [sc, xc]);
    unique(xl.map((x, i) => key(x, rv[i])), 'x / rank pairs (ties)', [xc, rc]);
    const xDomain = [...new Set(xl)].sort((a, b) => (isNaN(+a) || isNaN(+b) ? (a < b ? -1 : a > b ? 1 : 0) : +a - +b));
    cap(xDomain.length, 30, 'x steps', 'Use fewer time steps (e.g. every 5 years).');
    const names = distinct(sl);
    cap(names.length, 20, 'series', 'Keep only the series that are ever in the top N, e.g. QUALIFY or a semi-join on the top ranks.');
    const notes: string[] = [];
    const moves = (n: string) => {
      const rs = rows.map((_, i) => i).filter((i) => sl[i] === n).sort((a, b) => xDomain.indexOf(xl[a]) - xDomain.indexOf(xl[b])).map((i) => rv[i]!);
      return d3.sum(rs.slice(1), (r, i) => Math.abs(r - rs[i]));
    };
    let hl = strs(input, 'highlight');
    if (!hl) {
      hl = names.length <= MAX_SERIES ? names : [...names].sort((a, b) => moves(b) - moves(a)).slice(0, MAX_SERIES);
      if (names.length > MAX_SERIES) notes.push(`colored the ${MAX_SERIES} series that move the most (${hl.join(', ')}); pass highlight to choose`);
    }
    cap(hl.length, MAX_SERIES, 'highlighted series', 'Highlight fewer.');
    const missing = hl.filter((h) => !names.includes(h));
    if (missing.length) throw new ChartError(`highlight: ${missing.map((m) => JSON.stringify(m)).join(', ')} not found`, `Series: ${names.join(', ')}`);
    const color = colorMap(hl);
    const maxRank = d3.max(rv as number[])!;
    const f = frame(doc, { title: input.title, height: Math.max(320, 130 + maxRank * 24), margin: { left: 150, right: 150, bottom: 30, top: 30 } });
    const xs = d3.scalePoint(xDomain, [0, f.w]);
    const ys = d3.scalePoint(d3.range(1, maxRank + 1), [0, f.h]);
    const by = d3.group(rows.map((_, i) => ({ s: sl[i], x: xl[i], r: rv[i]! })), (d) => d.s);
    const ordered = [...names].sort((a, b) => Number(hl.includes(a)) - Number(hl.includes(b)));
    for (const n of ordered) {
      const pts = by.get(n)!.sort((a, b) => xDomain.indexOf(a.x) - xDomain.indexOf(b.x));
      const c = hl.includes(n) ? color(n) : OTHER;
      f.g.append('path').datum(pts).attr('fill', 'none').attr('stroke', c).attr('stroke-width', hl.includes(n) ? 3 : 1.5).attr('d', d3.line<any>().x((d) => xs(d.x)!).y((d) => ys(d.r)!));
      const dots = f.g.append('g').selectAll('circle').data(pts).join('circle').attr('cx', (d) => xs(d.x)!).attr('cy', (d) => ys(d.r)!).attr('r', 4).attr('fill', c).attr('stroke', INK.surface).attr('stroke-width', 1.5);
      tip(dots, (d) => `${n} · ${d.x}: #${d.r}`);
      const first = pts[0], last = pts[pts.length - 1];
      if (first.x === xDomain[0]) f.g.append('text').attr('x', -10).attr('y', ys(first.r)!).attr('dy', '0.35em').attr('text-anchor', 'end').attr('fill', hl.includes(n) ? INK.primary : INK.secondary).text(clipLabel(n, 22));
      if (last.x === xDomain[xDomain.length - 1]) f.g.append('text').attr('x', f.w + 10).attr('y', ys(last.r)!).attr('dy', '0.35em').attr('fill', hl.includes(n) ? INK.primary : INK.secondary).text(clipLabel(n, 22));
    }
    f.g.append('g').selectAll('text').data(xDomain).join('text').attr('x', (x) => xs(x)!).attr('y', -12).attr('text-anchor', 'middle').attr('fill', INK.secondary).text((x) => x);
    return { svg: f.svg.node()!, summary: `${names.length} series ranked across ${xDomain.length} steps (ranks 1–${maxRank})`, notes };
  },
};
