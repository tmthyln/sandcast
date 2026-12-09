import * as d3 from 'd3';
import {
  type ChartTool, ChartError, INK, MAX_SERIES, OTHER, cap, colorMap, distinct, fmt, frame, key, labels, natural, numbers,
  ordered, rowsOf, str, strs, tip, unique, xAxis, yAxis, seqInterp, divInterp, clipLabel, logDomain, ZERO,
} from './core.ts';

const TITLE = { type: 'string', description: 'Chart title.' } as const;

export const heatmap: ChartTool = {
  name: 'chart_heatmap',
  title: 'Heatmap (matrix)',
  gallery: 'https://observablehq.com/@mbostock/the-impact-of-vaccines',
  description: 'A grid of colored cells: x categories × y categories, colored by a numeric value (light→dark, or diverging around zero). Use for patterns across two dimensions, e.g. hour × weekday or item × year. One row per (x, y) cell; missing cells are left blank. Numeric-looking categories are sorted numerically.',
  params: {
    data: { type: 'string', description: 'Handle with one row per (x, y) cell.' },
    x: { type: 'string', description: 'Column for the columns (at most 80 distinct).' },
    y: { type: 'string', description: 'Column for the rows (at most 60 distinct).' },
    value: { type: 'string', description: 'Numeric column to color by.' },
    x_order: { type: 'array', items: { type: 'string' }, description: 'Optional order for x.' },
    y_order: { type: 'array', items: { type: 'string' }, description: 'Optional order for y.' },
    diverging: { type: 'boolean', description: 'Center colors on zero (red negative, blue positive).' },
    show_values: { type: 'boolean', description: 'Print each cell’s value in it (for small grids).' },
    title: TITLE,
  },
  required: ['data', 'x', 'y', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const xc = str(input, 'x'), yc = str(input, 'y'), vc = str(input, 'value');
    const xs = labels(rows, xc, 'x'), ys = labels(rows, yc, 'y');
    const { values } = numbers(rows, vc, 'value');
    unique(xs.map((x, i) => key(x, ys[i])), 'x / y cells', [xc, yc]);
    const xd = ordered(natural(distinct(xs)), strs(input, 'x_order'), 'x_order');
    const yd = ordered(natural(distinct(ys)), strs(input, 'y_order'), 'y_order');
    cap(xd.length, 80, 'x categories', 'Bin x more coarsely first.');
    cap(yd.length, 60, 'y categories', 'Filter or group y first.');
    const longest = d3.max(yd, (y) => y.length)!;
    const f = frame(doc, { title: input.title, height: Math.max(260, 120 + yd.length * 20), margin: { left: Math.min(200, 16 + longest * 6.3), bottom: 56, top: 26 } });
    const xb = d3.scaleBand(xd, [0, f.w]).padding(0.04), yb = d3.scaleBand(yd, [0, f.h]).padding(0.06);
    const vs = values.filter((v) => v !== null) as number[];
    const ext = d3.extent(vs) as [number, number];
    const m = Math.max(Math.abs(ext[0]), Math.abs(ext[1])) || 1;
    const zeroFloor = !input.diverging && ext[0] === 0;
    const color = input.diverging ? (v: number) => divInterp(0.5 + v / (2 * m))
      : zeroFloor ? (v: number) => (v === 0 ? ZERO : seqInterp(0.12 + 0.88 * (v / (ext[1] || 1))))
      : (v: number) => seqInterp((v - ext[0]) / (ext[1] - ext[0] || 1));
    const cells = rows.map((_, i) => ({ x: xs[i], y: ys[i], v: values[i] })).filter((c) => c.v !== null);
    const r = f.g.append('g').selectAll('rect').data(cells).join('rect')
      .attr('x', (c) => xb(c.x)!).attr('y', (c) => yb(c.y)!).attr('width', xb.bandwidth()).attr('height', yb.bandwidth()).attr('rx', 1.5).attr('fill', (c) => color(c.v!));
    tip(r, (c) => `${c.x} · ${c.y}: ${fmt(c.v!)}`);
    if (input.show_values && xb.bandwidth() > 22 && yb.bandwidth() > 11) {
      f.g.append('g').selectAll('text').data(cells).join('text').attr('x', (c) => xb(c.x)! + xb.bandwidth() / 2).attr('y', (c) => yb(c.y)! + yb.bandwidth() / 2).attr('dy', '0.35em')
        .attr('text-anchor', 'middle').attr('font-size', 9).attr('fill', (c) => ((c.v! - ext[0]) / (ext[1] - ext[0] || 1) > 0.55 && !input.diverging ? '#fff' : INK.primary)).text((c) => fmt(c.v!));
    }
    const missingCells = xd.length * yd.length - cells.length;
    const notes = missingCells > 0 ? [`${missingCells} of ${xd.length * yd.length} cells have no row and are blank (only x/y values present in the data get a column/row); add rows with 0 if missing means zero`] : [];
    const step = Math.ceil(xd.length / Math.floor(f.w / 28));
    const ax = xAxis(f, xb, { rotate: xd.some((x) => x.length > 4) });
    ax.selectAll('.tick').filter((_, i) => i % step !== 0).remove();
    ax.select('.domain').remove();
    f.g.append('g').call(d3.axisLeft(yb).tickSize(0)).call((g) => g.select('.domain').remove()).selectAll('text').attr('fill', INK.secondary).text((y: any) => clipLabel(String(y), 32));
    const kg = f.svg.append('g').attr('transform', `translate(${f.width - 230},${f.margin.top - 20})`);
    d3.range(10).forEach((i) => kg.append('rect').attr('x', 60 + i * 14).attr('width', 14).attr('height', 9).attr('fill', input.diverging ? divInterp(i / 9) : seqInterp(i / 9)));
    kg.append('text').attr('x', 54).attr('y', 8).attr('text-anchor', 'end').attr('font-size', 9.5).attr('fill', INK.secondary).text(fmt(input.diverging ? -m : ext[0]));
    kg.append('text').attr('x', 206).attr('y', 8).attr('font-size', 9.5).attr('fill', INK.secondary).text(fmt(input.diverging ? m : ext[1]));
    return { notes, svg: f.svg.node()!, summary: `${xd.length} × ${yd.length} grid, ${cells.length} cells; ${vc} from ${fmt(ext[0])} to ${fmt(ext[1])}` };
  },
};

export const histogram: ChartTool = {
  name: 'chart_histogram',
  title: 'Histogram',
  gallery: 'https://observablehq.com/@d3/histogram/2',
  description: 'Distribution of a numeric column: raw observations (one row per observation) are binned into bars. With facet, draws one small histogram per group on a shared x scale (at most 8) to compare distributions; each facet has its own count scale unless shared_y. Optionally use a log x scale for skewed data like latencies.',
  params: {
    data: { type: 'string', description: 'Handle with one row per observation.' },
    value: { type: 'string', description: 'Numeric column to bin.' },
    facet: { type: 'string', description: 'Optional column to split into stacked small multiples (at most 8 groups).' },
    facet_order: { type: 'array', items: { type: 'string' }, description: 'Optional order for facets.' },
    bins: { type: 'number', description: 'Approximate number of bins (default 40).' },
    log: { type: 'boolean', description: 'Bin on a log scale (positive values only).' },
    shared_y: { type: 'boolean', description: 'Facets share one count scale (default false: each facet scaled to its own maximum).' },
    title: TITLE,
  },
  required: ['data', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const vc = str(input, 'value');
    const { values, nulls } = numbers(rows, vc, 'value');
    const fs = input.facet ? labels(rows, str(input, 'facet'), 'facet') : rows.map(() => vc);
    if (rows.length < 20) throw new ChartError(`only ${rows.length} rows: a histogram needs raw observations, not pre-aggregated counts`, 'Pass one row per observation; for pre-counted data use chart_grouped_bar.');
    const groups = ordered(natural(distinct(fs)), strs(input, 'facet_order'), 'facet_order');
    cap(groups.length, MAX_SERIES, 'facets', 'Filter to fewer groups.');
    const pts = values.map((v, i) => ({ v, g: fs[i] })).filter((p) => p.v !== null) as { v: number; g: string }[];
    if (input.log && pts.some((p) => p.v <= 0)) throw new ChartError('log binning needs positive values', 'Filter out zeros first.');
    const t = (v: number) => (input.log ? Math.log10(v) : v);
    const ext = d3.extent(pts, (p) => t(p.v)) as [number, number];
    const bin = d3.bin<{ v: number; g: string }, number>().value((p) => t(p.v)).domain(ext).thresholds(input.bins ?? 40);
    const color = colorMap(groups);
    const facetH = groups.length > 1 ? Math.max(70, Math.floor(380 / groups.length)) : 380;
    const f = frame(doc, { title: input.title, height: 90 + groups.length * (facetH + 14) + 30, margin: { left: 64 } });
    const xs = d3.scaleLinear(ext, [0, f.w]);
    const binned = groups.map((g) => ({ g, bins: bin(pts.filter((p) => p.g === g)) }));
    const allMax = d3.max(binned, (bb) => d3.max(bb.bins, (d) => d.length))!;
    groups.forEach((g, gi) => {
      const b = binned[gi].bins;
      const top = gi * (facetH + 14);
      const ys = d3.scaleLinear([0, input.shared_y ? allMax : d3.max(b, (d) => d.length)!], [top + facetH, top + (groups.length > 1 ? 20 : 6)]).nice();
      const gg = f.g.append('g');
      const r = gg.selectAll('rect').data(b).join('rect').attr('x', (d) => xs(d.x0!) + 0.5).attr('width', (d) => Math.max(0, xs(d.x1!) - xs(d.x0!) - 1))
        .attr('y', (d) => ys(d.length)).attr('height', (d) => ys(0) - ys(d.length)).attr('fill', groups.length > 1 ? color(g) : '#2a78d6');
      tip(r, (d) => `${fmt(input.log ? 10 ** d.x0! : d.x0!)}–${fmt(input.log ? 10 ** d.x1! : d.x1!)}: ${d.length}`);
      gg.append('g').call(d3.axisLeft(ys).ticks(Math.max(2, facetH / 40)).tickSizeOuter(0)).call((a) => a.select('.domain').attr('stroke', INK.axis)).selectAll('text').attr('fill', INK.secondary);
      gg.append('line').attr('x2', f.w).attr('y1', ys(0)).attr('y2', ys(0)).attr('stroke', INK.axis);
      if (groups.length > 1) gg.append('text').attr('x', 6).attr('y', top + 14).attr('font-weight', 600).text(`${clipLabel(g, 40)} (n=${d3.sum(b, (d) => d.length)})`);
    });
    const ax = f.g.append('g').attr('transform', `translate(0,${groups.length * (facetH + 14) - 14})`)
      .call(d3.axisBottom(xs).ticks(f.w / 80).tickFormat((v) => fmt(input.log ? 10 ** +v : +v)));
    ax.selectAll('text').attr('fill', INK.secondary);
    f.g.append('text').attr('x', f.w).attr('y', groups.length * (facetH + 14) + 18).attr('text-anchor', 'end').attr('fill', INK.secondary).text(`${vc}${input.log ? ' (log scale)' : ''}`);
    return { svg: f.svg.node()!, summary: `${pts.length} observations in ${groups.length} panel(s), ${binned[0].bins.length} bins${nulls ? `; ${nulls} nulls dropped` : ''}` };
  },
};

export const boxPlot: ChartTool = {
  name: 'chart_box_plot',
  title: 'Box plot',
  gallery: 'https://observablehq.com/@d3/box-plot/2',
  description: 'Box-and-whisker summaries (median, quartiles, 1.5×IQR whiskers, outlier dots) of a numeric column for each group, from raw observations (one row per observation). Optional color splits each group into side-by-side boxes (at most 4 subgroups). Groups are sorted by median unless order is given.',
  params: {
    data: { type: 'string', description: 'Handle with one row per observation.' },
    group: { type: 'string', description: 'Column for the groups along x (at most 30).' },
    value: { type: 'string', description: 'Numeric column.' },
    color: { type: 'string', description: 'Optional subgroup column (at most 4 values), drawn side by side.' },
    order: { type: 'array', items: { type: 'string' }, description: 'Optional order for groups.' },
    log: { type: 'boolean', description: 'Log scale y.' },
    title: TITLE,
  },
  required: ['data', 'group', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const gc = str(input, 'group'), vc = str(input, 'value');
    const gs = labels(rows, gc, 'group');
    const cs = input.color ? labels(rows, str(input, 'color'), 'color') : rows.map(() => '');
    const { values, nulls } = numbers(rows, vc, 'value');
    const pts = values.map((v, i) => ({ v, g: gs[i], c: cs[i] })).filter((p) => p.v !== null) as { v: number; g: string; c: string }[];
    const sub = natural(distinct(pts.map((p) => p.c)));
    cap(sub.length, 4, 'color subgroups', 'Use at most 4 subgroups.');
    const stats = (vs: number[]) => {
      const s = vs.sort(d3.ascending);
      const q1 = d3.quantileSorted(s, 0.25)!, q2 = d3.quantileSorted(s, 0.5)!, q3 = d3.quantileSorted(s, 0.75)!, iqr = q3 - q1;
      const lo = d3.min(s.filter((v) => v >= q1 - 1.5 * iqr))!, hi = d3.max(s.filter((v) => v <= q3 + 1.5 * iqr))!;
      return { q1, q2, q3, lo, hi, out: s.filter((v) => v < lo || v > hi), n: s.length };
    };
    const byGroup = d3.group(pts, (p) => p.g);
    const counts = [...byGroup.values()].map((v) => v.length);
    if (d3.max(counts)! < 5) throw new ChartError('each group has fewer than 5 observations: box plots need raw observations, not aggregates', 'Pass one row per observation.');
    let groups = [...byGroup.keys()];
    cap(groups.length, 30, 'groups', 'Filter to fewer groups.');
    const medians = new Map(groups.map((g) => [g, d3.median(byGroup.get(g)!, (p) => p.v)!]));
    groups = input.order ? ordered(groups, strs(input, 'order'), 'order') : groups.sort((a, b) => medians.get(a)! - medians.get(b)!);
    const color = colorMap(sub);
    const f = frame(doc, { title: input.title, legend: sub.length > 1 ? sub.map((n) => ({ name: n, color: color(n) })) : undefined, margin: { bottom: 70 } });
    const x0 = d3.scaleBand(groups, [0, f.w]).padding(0.25), x1 = d3.scaleBand(sub, [0, x0.bandwidth()]).padding(0.12);
    const ext = d3.extent(pts, (p) => p.v) as [number, number];
    if (input.log && ext[0] <= 0) throw new ChartError('log scale needs positive values');
    const ys = input.log ? d3.scaleLog(logDomain(ext), [f.h, 0]) : d3.scaleLinear(ext, [f.h, 0]).nice();
    yAxis(f, ys, { format: (v: number) => fmt(v), label: vc });
    for (const g of groups) for (const c of sub) {
      const vs = byGroup.get(g)!.filter((p) => p.c === c).map((p) => p.v);
      if (!vs.length) continue;
      const s = stats(vs);
      const x = x0(g)! + x1(c)!, w = x1.bandwidth(), cx = x + w / 2, col = sub.length > 1 ? color(c) : '#2a78d6';
      const bg = f.g.append('g');
      bg.append('line').attr('x1', cx).attr('x2', cx).attr('y1', ys(s.lo)).attr('y2', ys(s.hi)).attr('stroke', INK.secondary);
      bg.append('rect').attr('x', x).attr('width', w).attr('y', ys(s.q3)).attr('height', Math.max(1, ys(s.q1) - ys(s.q3))).attr('fill', col).attr('fill-opacity', 0.85);
      bg.append('line').attr('x1', x).attr('x2', x + w).attr('y1', ys(s.q2)).attr('y2', ys(s.q2)).attr('stroke', INK.surface).attr('stroke-width', 2);
      bg.selectAll('circle').data(s.out.length > 60 ? s.out.filter((_, i) => i % Math.ceil(s.out.length / 60) === 0) : s.out).join('circle')
        .attr('cx', cx).attr('cy', (v) => ys(v)).attr('r', 2).attr('fill', 'none').attr('stroke', col);
      tip(bg, () => `${g}${c ? ` · ${c}` : ''} (n=${s.n})\nmedian ${fmt(s.q2)}, IQR ${fmt(s.q1)}–${fmt(s.q3)}, ${s.out.length} outliers`);
    }
    xAxis(f, x0, { rotate: groups.some((g) => g.length > 8) || groups.length > 12 });
    return { svg: f.svg.node()!, summary: `${groups.length} groups${sub.length > 1 ? ` × ${sub.length} subgroups` : ''}, ${pts.length} observations${nulls ? ` (${nulls} nulls dropped)` : ''}` };
  },
};

export const beeswarm: ChartTool = {
  name: 'chart_beeswarm',
  title: 'Beeswarm',
  gallery: 'https://observablehq.com/@d3/beeswarm/2',
  description: 'One dot per row along a numeric x axis, packed so dots don’t overlap: shows every observation’s position, clusters and outliers. Optional group gives one swarm row per group (at most 10), color colors dots by a category (at most 8), size sizes dots by a numeric column, and label names the most extreme points. At most 1500 rows.',
  params: {
    data: { type: 'string', description: 'Handle with one row per dot.' },
    x: { type: 'string', description: 'Numeric column for position.' },
    group: { type: 'string', description: 'Optional column: one swarm row per group.' },
    color: { type: 'string', description: 'Optional category column for dot color.' },
    size: { type: 'string', description: 'Optional numeric column for dot area.' },
    label: { type: 'string', description: 'Optional column used to label up to 12 extreme dots.' },
    log: { type: 'boolean', description: 'Log scale x.' },
    title: TITLE,
  },
  required: ['data', 'x'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    cap(rows.length, 1500, 'rows', 'Sample or filter first (USING SAMPLE 1500 in sql).');
    const xc = str(input, 'x');
    const { values } = numbers(rows, xc, 'x');
    const gs = input.group ? labels(rows, str(input, 'group'), 'group') : rows.map(() => '');
    const cs = input.color ? labels(rows, str(input, 'color'), 'color') : rows.map(() => '');
    const ss = input.size ? numbers(rows, str(input, 'size'), 'size').values : rows.map(() => 1);
    const ls = input.label ? labels(rows, str(input, 'label'), 'label') : rows.map(() => '');
    const pts = values.map((v, i) => ({ v, g: gs[i], c: cs[i], s: ss[i] ?? 0, l: ls[i], x: 0, y: 0, r: 3 })).filter((p) => p.v !== null) as any[];
    const groups = natural(distinct(pts.map((p) => p.g)));
    cap(groups.length, 10, 'groups', 'Filter to fewer groups.');
    const colors = natural(distinct(pts.map((p) => p.c)));
    cap(colors.length, MAX_SERIES, 'color categories', 'Fold small categories into "Other" first.');
    const color = colorMap(colors);
    const f = frame(doc, { title: input.title, legend: input.color ? colors.map((n) => ({ name: n, color: color(n) })) : undefined, height: Math.max(300, 120 + groups.length * Math.max(60, 300 / groups.length)), margin: { left: input.group ? 140 : 30 } });
    const ext = d3.extent(pts, (p: any) => p.v as number) as [number, number];
    if (input.log && ext[0] <= 0) throw new ChartError('log scale needs positive values');
    const xs = (input.log ? d3.scaleLog() : d3.scaleLinear()).domain(ext).range([0, f.w]).nice();
    const rs = d3.scaleSqrt([0, d3.max(pts, (p: any) => p.s as number) || 1], [0, input.size ? 14 : 3]);
    const bandH = f.h / groups.length;
    for (const g of groups) {
      const gp = pts.filter((p: any) => p.g === g).sort((a: any, b: any) => b.s - a.s);
      const placed: any[] = [];
      for (const p of gp) {
        p.r = Math.max(1.6, rs(p.s)); p.x = xs(p.v);
        let best = 0;
        for (let k = 0; k < 400; k++) {
          const off = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 1.2;
          if (placed.every((q) => (q.x - p.x) ** 2 + (q.y - off) ** 2 >= (q.r + p.r + 0.6) ** 2)) { best = off; break; }
        }
        p.y = best;
        placed.push(p);
      }
      const cy = groups.indexOf(g) * bandH + bandH / 2;
      const sel = f.g.append('g').selectAll('circle').data(gp).join('circle').attr('cx', (p: any) => p.x).attr('cy', (p: any) => cy + Math.max(-bandH / 2, Math.min(bandH / 2, p.y))).attr('r', (p: any) => p.r)
        .attr('fill', (p: any) => (input.color ? color(p.c) : '#2a78d6')).attr('fill-opacity', 0.85).attr('stroke', INK.surface).attr('stroke-width', 0.6);
      tip(sel, (p: any) => `${p.l ? p.l + ': ' : ''}${fmt(p.v)}`);
      if (input.group) f.g.append('text').attr('x', -10).attr('y', cy).attr('dy', '0.35em').attr('text-anchor', 'end').attr('fill', INK.secondary).text(clipLabel(g, 22));
      if (input.group && groups.indexOf(g) > 0) f.g.append('line').attr('x2', f.w).attr('y1', cy - bandH / 2).attr('y2', cy - bandH / 2).attr('stroke', INK.grid);
    }
    if (input.label) {
      const sorted = [...pts].sort((a: any, b: any) => a.v - b.v);
      const ex = [...sorted.slice(0, 6), ...sorted.slice(-6)];
      const seen = new Set();
      for (const p of ex) {
        if (seen.has(p)) continue; seen.add(p);
        const cy = groups.indexOf(p.g) * bandH + bandH / 2 + p.y;
        f.g.append('text').attr('x', p.x).attr('y', cy - p.r - 3).attr('text-anchor', 'middle').attr('font-size', 9.5).attr('fill', INK.primary).text(clipLabel(p.l, 18));
      }
    }
    xAxis(f, xs, { format: (v: number) => fmt(v), label: xc, ticks: input.log ? 6 : undefined });
    return { svg: f.svg.node()!, summary: `${pts.length} dots${input.group ? ` in ${groups.length} rows` : ''}${input.color ? `, ${colors.length} colors` : ''}` };
  },
};

export const ridgeline: ChartTool = {
  name: 'chart_ridgeline',
  title: 'Ridgeline plot',
  gallery: 'https://observablehq.com/@d3/ridgeline-plot',
  description: 'Overlapping area curves, one ridge per group, on a shared x axis. Two modes: give value (raw observations, one row per observation) to draw each group’s smoothed density; or give x and y (one row per (group, x)) to draw each group’s series as is, e.g. traffic by hour per location. At most 40 groups.',
  params: {
    data: { type: 'string', description: 'Handle: raw observations (value mode) or one row per (group, x) (series mode).' },
    group: { type: 'string', description: 'Column naming each ridge.' },
    value: { type: 'string', description: 'Density mode: numeric observations column.' },
    x: { type: 'string', description: 'Series mode: numeric x column.' },
    y: { type: 'string', description: 'Series mode: numeric y column.' },
    order: { type: 'array', items: { type: 'string' }, description: 'Optional order for groups (top to bottom).' },
    overlap: { type: 'number', description: 'How much ridges overlap (default 1.5).' },
    title: TITLE,
  },
  required: ['data', 'group'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const gs = labels(rows, str(input, 'group'), 'group');
    let curves: Map<string, [number, number][]>;
    let xExt: [number, number];
    let note = '';
    if (input.value !== undefined) {
      if (input.x !== undefined || input.y !== undefined) throw new ChartError('give either value (density mode) or x and y (series mode), not both');
      const { values } = numbers(rows, str(input, 'value'), 'value');
      const by = d3.group(values.map((v, i) => ({ v, g: gs[i] })).filter((p) => p.v !== null) as { v: number; g: string }[], (p) => p.g);
      if (d3.max([...by.values()], (v) => v.length)! < 10) throw new ChartError('groups have fewer than 10 observations: density mode needs raw observations', 'For pre-aggregated data, use series mode with x and y.');
      const all = [...by.values()].flat().map((p) => p.v);
      xExt = d3.extent(all) as [number, number];
      const sd = d3.deviation(all) || 1;
      const bw = 1.06 * sd * all.length ** -0.2 * 1.5;
      const grid = d3.ticks(xExt[0] - bw, xExt[1] + bw, 120);
      xExt = [grid[0], grid[grid.length - 1]];
      curves = new Map([...by].map(([g, ps]) => [g, grid.map((x) => [x, d3.mean(ps, (p) => Math.exp(-0.5 * ((x - p.v) / bw) ** 2))! / (bw * Math.sqrt(2 * Math.PI))] as [number, number])]));
      note = 'density curves (each scaled to its own shape; areas are equal)';
    } else {
      const xc = str(input, 'x'), yc = str(input, 'y');
      const xv = numbers(rows, xc, 'x').values, yv = numbers(rows, yc, 'y').values;
      unique(gs.map((g, i) => key(g, xv[i])), 'group / x pairs', [str(input, 'group'), xc]);
      curves = d3.group(rows.map((_, i) => [xv[i], yv[i], gs[i]] as const).filter((r) => r[0] !== null && r[1] !== null), (r) => r[2]) as any;
      curves = new Map([...curves].map(([g, rs]) => [g, (rs as any).map((r: any) => [r[0], r[1]]).sort((a: any, b: any) => a[0] - b[0])]));
      xExt = d3.extent([...curves.values()].flat(), (p) => p[0]) as [number, number];
      note = 'series on a shared y scale';
    }
    let groups = [...curves.keys()];
    groups = ordered(natural(groups), strs(input, 'order'), 'order');
    cap(groups.length, 40, 'groups', 'Filter to fewer groups.');
    const rowH = Math.max(16, Math.min(46, Math.floor(400 / groups.length)));
    const overlap = input.overlap ?? 1.5;
    const f = frame(doc, { title: input.title, height: 90 + groups.length * rowH + rowH * overlap + 40, margin: { left: 140, top: rowH * overlap } });
    const xs = d3.scaleLinear(xExt, [0, f.w]);
    const ymax = d3.max([...curves.values()].flat(), (p) => p[1])!;
    const ys = d3.scaleLinear([0, ymax || 1], [0, -rowH * (1 + overlap)]);
    groups.forEach((g, i) => {
      const pts = curves.get(g)!;
      const base = i * rowH + rowH;
      const gg = f.g.append('g').attr('transform', `translate(0,${base})`);
      gg.append('path').datum(pts).attr('fill', seqInterp(0.25 + 0.6 * (i / Math.max(1, groups.length - 1)))).attr('fill-opacity', 0.85)
        .attr('d', d3.area<[number, number]>().curve(d3.curveBasis).x((p) => xs(p[0])).y0(0).y1((p) => ys(p[1])));
      gg.append('path').datum(pts).attr('fill', 'none').attr('stroke', INK.surface).attr('stroke-width', 1.2)
        .attr('d', d3.line<[number, number]>().curve(d3.curveBasis).x((p) => xs(p[0])).y((p) => ys(p[1])));
      gg.append('text').attr('x', -8).attr('y', -3).attr('text-anchor', 'end').attr('fill', INK.secondary).text(clipLabel(g, 22));
    });
    const ax = f.g.append('g').attr('transform', `translate(0,${groups.length * rowH + 8})`).call(d3.axisBottom(xs).ticks(f.w / 80).tickFormat((v) => fmt(+v)));
    ax.selectAll('text').attr('fill', INK.secondary);
    return { svg: f.svg.node()!, summary: `${groups.length} ridges; ${note}` };
  },
};

