import * as d3 from 'd3';
import {
  type ChartTool, ChartError, INK, MAX_SERIES, SERIES, DIV_NEG, DIV_POS, DIV_MID, cap, colorMap, column, distinct, fmt, frame,
  key, labels, natural, numbers, ordered, rowsOf, str, strs, tip, unique, xAxis, yAxis, clipLabel,
} from './core.ts';

const TITLE = { type: 'string', description: 'Chart title.' } as const;

function longBars(input: Record<string, any>, rows: any[]) {
  const x = str(input, 'x'), y = str(input, 'y'), s = input.series === undefined ? undefined : str(input, 'series');
  const xs = labels(rows, x, 'x');
  const { values, nulls } = numbers(rows, y, 'y');
  const ss = s ? labels(rows, s, 'series') : rows.map(() => y);
  unique(xs.map((v, i) => key(v, ss[i])), s ? 'x / series pairs' : 'x values', s ? [x, s] : [x]);
  let xDomain = ordered(natural(distinct(xs)), strs(input, 'x_order'), 'x_order');
  const sDomain = ordered(distinct(ss), strs(input, 'series_order'), 'series_order');
  cap(sDomain.length, MAX_SERIES, 'series', 'Keep the largest few series and combine the rest into "Other" in sql (CASE WHEN ... ELSE \'Other\' END), or filter.');
  cap(xDomain.length, 60, 'x categories', 'Filter or bin the x column first (e.g. date_trunc or a CASE).');
  const cell = new Map<string, number>();
  xs.forEach((v, i) => cell.set(key(v, ss[i]), values[i] ?? 0));
  const totals = new Map(xDomain.map((v) => [v, d3.sum(sDomain, (sv) => cell.get(key(v, sv)) ?? 0)]));
  if (input.sort === 'total') xDomain = [...xDomain].sort((a, b) => totals.get(b)! - totals.get(a)!);
  return { x, y, s, xDomain, sDomain, cell, totals, nulls };
}

const barCommon = {
  data: { type: 'string', description: 'Handle with one row per bar segment: an x category, a series category and a numeric y.' },
  x: { type: 'string', description: 'Column for the x categories (bars).' },
  y: { type: 'string', description: 'Numeric column for bar length.' },
  series: { type: 'string', description: `Column for the series (stack segments / bars within a group). At most ${MAX_SERIES} distinct values. Omit for a single series.` },
  x_order: { type: 'array', items: { type: 'string' }, description: 'Optional explicit order for x categories (others follow).' },
  series_order: { type: 'array', items: { type: 'string' }, description: 'Optional explicit order for series.' },
  sort: { type: 'string', enum: ['data', 'total'], description: 'Order x by first appearance/natural order (default) or by descending total.' },
  title: TITLE,
} as const;

export const stackedBar: ChartTool = {
  name: 'chart_stacked_bar',
  title: 'Stacked bar chart',
  gallery: 'https://observablehq.com/@d3/stacked-bar-chart/2',
  description: 'Stacked vertical bars: one bar per x category, split into colored series segments. Set normalize to compare composition (each bar sums to 100%). Data must be long format with exactly one row per (x, series); the chart does not aggregate.',
  params: { ...barCommon, normalize: { type: 'boolean', description: 'Scale each bar to 100% to compare shares instead of totals.' } },
  required: ['data', 'x', 'y'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const b = longBars(input, rows);
    const color = colorMap(b.sDomain);
    const f = frame(doc, { title: input.title, legend: b.s ? b.sDomain.map((n) => ({ name: n, color: color(n) })) : undefined, margin: { bottom: 70 } });
    const stack = d3.stack<string>().keys(b.sDomain).value((xv, sv) => {
      const v = b.cell.get(key(xv, sv)) ?? 0;
      return input.normalize ? v / (b.totals.get(xv) || 1) : v;
    })(b.xDomain);
    if (stack.some((layer) => layer.some(([lo, hi]) => hi < lo))) throw new ChartError('stacked bars need non-negative y values', 'Use chart_grouped_bar or chart_diverging_stacked_bar for negative values.');
    const xs = d3.scaleBand(b.xDomain, [0, f.w]).padding(0.18);
    const ymax = d3.max(stack, (l) => d3.max(l, (d) => d[1]))!;
    const ys = d3.scaleLinear([0, ymax || 1], [f.h, 0]).nice();
    yAxis(f, ys, { format: input.normalize ? d3.format('.0%') : (v: number) => fmt(v), label: input.normalize ? `share of ${b.y}` : b.y });
    for (const layer of stack) {
      const sel = f.g.append('g').attr('fill', color(layer.key)).selectAll('rect').data(layer).join('rect')
        .attr('x', (d) => xs(String(d.data))!).attr('y', (d) => ys(d[1]))
        .attr('height', (d) => Math.max(0, ys(d[0]) - ys(d[1]) - (d[1] > d[0] ? 1 : 0))).attr('width', xs.bandwidth());
      tip(sel, (d) => `${d.data} · ${layer.key}: ${fmt(b.cell.get(key(d.data, layer.key)) ?? 0)}`);
    }
    xAxis(f, xs, { rotate: b.xDomain.some((v) => v.length > 6) || b.xDomain.length > 14 });
    return { svg: f.svg.node()!, summary: `${b.xDomain.length} bars × ${b.sDomain.length} series${input.normalize ? ' (normalized to 100%)' : `, tallest total ${fmt(ymax)}`}` };
  },
};

export const groupedBar: ChartTool = {
  name: 'chart_grouped_bar',
  title: 'Grouped bar chart',
  gallery: 'https://observablehq.com/@d3/grouped-bar-chart/2',
  description: 'Side-by-side bars: one group per x category with one bar per series, for comparing series within each category. Data must be long format with one row per (x, series); y may be negative.',
  params: barCommon,
  required: ['data', 'x', 'y', 'series'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const b = longBars(input, rows);
    const color = colorMap(b.sDomain);
    const f = frame(doc, { title: input.title, legend: b.sDomain.map((n) => ({ name: n, color: color(n) })), margin: { bottom: 70 } });
    const x0 = d3.scaleBand(b.xDomain, [0, f.w]).paddingInner(0.15).paddingOuter(0.05);
    const x1 = d3.scaleBand(b.sDomain, [0, x0.bandwidth()]).padding(0.06);
    const vals = [...b.cell.values()];
    const ys = d3.scaleLinear([Math.min(0, d3.min(vals)!), Math.max(0, d3.max(vals)!)], [f.h, 0]).nice();
    yAxis(f, ys, { format: (v: number) => fmt(v), label: b.y });
    const g = f.g.append('g').selectAll('g').data(b.xDomain).join('g').attr('transform', (xv) => `translate(${x0(xv)},0)`);
    const bars = g.selectAll('rect').data((xv) => b.sDomain.filter((sv) => b.cell.has(key(xv, sv))).map((sv) => ({ xv, sv, v: b.cell.get(key(xv, sv))! }))).join('rect')
      .attr('x', (d) => x1(d.sv)!).attr('width', x1.bandwidth())
      .attr('y', (d) => ys(Math.max(0, d.v))).attr('height', (d) => Math.abs(ys(d.v) - ys(0)))
      .attr('fill', (d) => color(d.sv));
    tip(bars, (d) => `${d.xv} · ${d.sv}: ${fmt(d.v)}`);
    f.g.append('line').attr('x2', f.w).attr('y1', ys(0)).attr('y2', ys(0)).attr('stroke', INK.axis);
    xAxis(f, x0, { rotate: b.xDomain.some((v) => v.length > 8) || b.xDomain.length > 14 });
    return { svg: f.svg.node()!, summary: `${b.xDomain.length} groups × ${b.sDomain.length} bars` };
  },
};

export const divergingStackedBar: ChartTool = {
  name: 'chart_diverging_stacked_bar',
  title: 'Diverging stacked bar chart',
  gallery: 'https://observablehq.com/@d3/diverging-stacked-bar-chart/2',
  description: 'Horizontal bars that diverge from a center line, e.g. Likert survey responses (negative levels left, positive right) or a population pyramid (two levels: first left, second right). One row per (y item, level) with a numeric count. Levels are ordered from most negative to most positive via level_order; a neutral level is split evenly across the center. Values are magnitudes (the chart places levels left or right); bars appear top to bottom in data order unless sort is set. By default each bar is normalized to 100%.',
  params: {
    data: { type: 'string', description: 'Handle with one row per (y item, level) and a numeric value (e.g. response count).' },
    y: { type: 'string', description: 'Column for the bar labels (e.g. question).' },
    level: { type: 'string', description: 'Column for the ordered levels (e.g. response). At most 8 distinct.' },
    value: { type: 'string', description: 'Numeric column (count or share).' },
    level_order: { type: 'array', items: { type: 'string' }, description: 'All levels from most negative to most positive. Required.' },
    neutral: { type: 'string', description: 'The level to center (split half left, half right), if any.' },
    normalize: { type: 'boolean', description: 'Show shares of each bar (default true). Set false to show raw values.' },
    sort: { type: 'string', enum: ['data', 'net'], description: 'Order bars as given (default) or by net positive share.' },
    title: TITLE,
  },
  required: ['data', 'y', 'level', 'value', 'level_order'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const yCol = str(input, 'y'), lCol = str(input, 'level'), vCol = str(input, 'value');
    const ys = labels(rows, yCol, 'y'), ls = labels(rows, lCol, 'level');
    const { values } = numbers(rows, vCol, 'value');
    unique(ys.map((v, i) => key(v, ls[i])), 'y / level pairs', [yCol, lCol]);
    const found = distinct(ls);
    const order = strs(input, 'level_order')!;
    const extra = found.filter((l) => !order.includes(l));
    if (extra.length) throw new ChartError(`level values ${extra.map((e) => JSON.stringify(e)).join(', ')} are not in level_order`, `level_order must list every level (found: ${found.map((e) => JSON.stringify(e)).join(', ')}). Clean or recode the levels in sandcast first if they are inconsistent.`);
    const levels = ordered(found, order, 'level_order').filter((l) => found.includes(l) || order.includes(l));
    cap(levels.length, 8, 'levels', 'Combine levels first.');
    const neutral = input.neutral as string | undefined;
    if (neutral !== undefined && !levels.includes(neutral)) throw new ChartError(`neutral level ${JSON.stringify(neutral)} is not in level_order`);
    const ni = neutral === undefined ? -1 : levels.indexOf(neutral);
    const half = ni >= 0 ? ni : levels.length / 2;
    const neg = levels.filter((_, i) => i < half), pos = levels.filter((_, i) => i > half || (ni < 0 && i >= half));
    const colorOf = new Map<string, string>();
    neg.forEach((l, i) => colorOf.set(l, DIV_NEG[DIV_NEG.length - neg.length + i] ?? DIV_NEG[0]));
    pos.forEach((l, i) => colorOf.set(l, DIV_POS[i] ?? DIV_POS[DIV_POS.length - 1]));
    if (neutral !== undefined) colorOf.set(neutral, DIV_MID);
    let yDomain = distinct(ys);
    cap(yDomain.length, 40, 'bars', 'Filter to fewer items first.');
    const cell = new Map<string, number>();
    ys.forEach((y, i) => cell.set(key(y, ls[i]), values[i] ?? 0));
    if (values.some((v) => (v ?? 0) < 0)) throw new ChartError('values must be non-negative counts or shares', 'The chart places levels left or right itself; give magnitudes.');
    const normalize = input.normalize !== false;
    const total = (y: string) => (normalize ? d3.sum(levels, (l) => cell.get(key(y, l)) ?? 0) || 1 : 1);
    const segs = yDomain.map((y) => {
      const t = total(y);
      const v = (l: string) => (cell.get(key(y, l)) ?? 0) / t;
      const out: { y: string; l: string; x0: number; x1: number; v: number }[] = [];
      let left = -(neutral !== undefined ? v(neutral) / 2 : 0);
      for (const l of [...neg].reverse()) { out.push({ y, l, x0: left - v(l), x1: left, v: v(l) }); left -= v(l); }
      if (neutral !== undefined) out.push({ y, l: neutral, x0: -v(neutral) / 2, x1: v(neutral) / 2, v: v(neutral) });
      let right = neutral !== undefined ? v(neutral) / 2 : 0;
      for (const l of pos) { out.push({ y, l, x0: right, x1: right + v(l), v: v(l) }); right += v(l); }
      return { y, out, net: d3.sum(pos, v) - d3.sum(neg, v) };
    });
    if (input.sort === 'net') { segs.sort((a, b) => b.net - a.net); yDomain = segs.map((s) => s.y); }
    const longest = d3.max(yDomain, (y) => y.length)!;
    const f = frame(doc, { title: input.title, legend: levels.map((l) => ({ name: l, color: colorOf.get(l)! })), margin: { left: Math.min(260, 14 + Math.min(longest, 40) * 6.2) }, height: Math.max(260, 120 + yDomain.length * 26) });
    const ext = d3.max(segs, (s) => d3.max(s.out, (o) => Math.max(Math.abs(o.x0), Math.abs(o.x1))))!;
    const xs = d3.scaleLinear([-ext, ext], [0, f.w]).nice();
    const yb = d3.scaleBand(yDomain, [0, f.h]).padding(0.2);
    xAxis(f, xs, { format: normalize ? (v: number) => d3.format('.0%')(Math.abs(v)) : (v: number) => fmt(Math.abs(v)) });
    f.g.append('g').selectAll('line').data(xs.ticks()).join('line').attr('x1', (d) => xs(d)).attr('x2', (d) => xs(d)).attr('y2', f.h).attr('stroke', INK.grid);
    const all = segs.flatMap((s) => s.out);
    const r = f.g.append('g').selectAll('rect').data(all).join('rect')
      .attr('x', (d) => xs(d.x0)).attr('width', (d) => Math.max(0, xs(d.x1) - xs(d.x0) - 1)).attr('y', (d) => yb(d.y)!).attr('height', yb.bandwidth())
      .attr('fill', (d) => colorOf.get(d.l)!);
    tip(r, (d) => `${d.y} · ${d.l}: ${normalize ? d3.format('.1%')(d.v) : fmt(d.v)}`);
    f.g.append('line').attr('x1', xs(0)).attr('x2', xs(0)).attr('y2', f.h).attr('stroke', INK.primary);
    f.g.append('g').selectAll('text').data(yDomain).join('text').attr('x', -8).attr('y', (y) => yb(y)! + yb.bandwidth() / 2).attr('dy', '0.35em').attr('text-anchor', 'end').attr('fill', INK.secondary).text((y) => clipLabel(y, 40));
    return { svg: f.svg.node()!, summary: `${yDomain.length} diverging bars over ${levels.length} levels (${neg.length} left${neutral !== undefined ? ', 1 neutral' : ''}, ${pos.length} right)${normalize ? ', normalized' : ''}` };
  },
};

export const marimekko: ChartTool = {
  name: 'chart_marimekko',
  title: 'Marimekko chart',
  gallery: 'https://observablehq.com/@d3/marimekko-chart',
  description: 'A 100% stacked chart where each column’s width is its share of the grand total and each segment’s height is its share within the column: shows two-level composition (e.g. market share by region and segment) in one view. One row per (x, y) with a non-negative numeric value.',
  params: {
    data: { type: 'string', description: 'Handle with one row per (x, y) pair and a value.' },
    x: { type: 'string', description: 'Column for the columns (their width is their total share).' },
    y: { type: 'string', description: `Column for the segments within each column. At most ${MAX_SERIES} distinct values.` },
    value: { type: 'string', description: 'Non-negative numeric column.' },
    title: TITLE,
  },
  required: ['data', 'x', 'y', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const xc = str(input, 'x'), yc = str(input, 'y'), vc = str(input, 'value');
    const xs = labels(rows, xc, 'x'), ys = labels(rows, yc, 'y');
    const { values } = numbers(rows, vc, 'value');
    unique(xs.map((v, i) => key(v, ys[i])), 'x / y pairs', [xc, yc]);
    if (values.some((v) => (v ?? 0) < 0)) throw new ChartError('values must be non-negative');
    const yDomain = distinct(ys);
    cap(yDomain.length, MAX_SERIES, 'y segments', 'Fold small segments into "Other" first.');
    const totals = d3.rollup(rows.map((_, i) => i), (ii) => d3.sum(ii, (i) => values[i] ?? 0), (i) => xs[i]);
    const xDomain = [...totals.keys()].sort((a, b) => totals.get(b)! - totals.get(a)!);
    cap(xDomain.length, 20, 'x columns', 'Fold small columns into "Other" first.');
    const grand = d3.sum(totals.values());
    const color = colorMap(yDomain);
    const f = frame(doc, { title: input.title, legend: yDomain.map((n) => ({ name: n, color: color(n) })), margin: { bottom: 52, left: 48 } });
    const xScale = d3.scaleLinear([0, grand], [0, f.w]);
    const yScale = d3.scaleLinear([0, 1], [f.h, 0]);
    let x0 = 0;
    for (const xv of xDomain) {
      const t = totals.get(xv)!;
      let y0 = 0;
      for (const yv of yDomain) {
        const i = rows.findIndex((_, j) => xs[j] === xv && ys[j] === yv);
        const v = i < 0 ? 0 : values[i] ?? 0;
        const share = t ? v / t : 0;
        const r = f.g.append('rect').attr('x', xScale(x0)).attr('width', Math.max(0, xScale(x0 + t) - xScale(x0) - 1.5))
          .attr('y', yScale(y0 + share)).attr('height', Math.max(0, yScale(y0) - yScale(y0 + share) - (share > 0 ? 1.5 : 0))).attr('fill', color(yv));
        r.append('title').text(`${xv} · ${yv}: ${fmt(v)} (${d3.format('.1%')(share)} of ${xv}, ${d3.format('.1%')(v / grand)} of total)`);
        const wpx = xScale(x0 + t) - xScale(x0), hpx = yScale(y0) - yScale(y0 + share);
        if (wpx > 40 && hpx > 16) f.g.append('text').attr('x', xScale(x0) + 4).attr('y', yScale(y0 + share) + 12).attr('fill', '#fff').attr('font-size', 10).text(d3.format('.0%')(share));
        y0 += share;
      }
      const wpx = xScale(x0 + t) - xScale(x0);
      f.g.append('text').attr('x', xScale(x0) + wpx / 2).attr('y', f.h + 16).attr('text-anchor', 'middle').attr('fill', INK.primary).text(clipLabel(xv, Math.max(3, Math.floor(wpx / 6.5))));
      f.g.append('text').attr('x', xScale(x0) + wpx / 2).attr('y', f.h + 30).attr('text-anchor', 'middle').attr('fill', INK.secondary).attr('font-size', 10).text(d3.format('.0%')(t / grand));
      x0 += t;
    }
    f.g.append('g').call(d3.axisLeft(yScale).ticks(5, '%')).call((g) => g.select('.domain').remove()).attr('font-family', null);
    return { svg: f.svg.node()!, summary: `${xDomain.length} columns × ${yDomain.length} segments; column widths are shares of the grand total ${fmt(grand)}` };
  },
};

