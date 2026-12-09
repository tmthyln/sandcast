import * as d3 from 'd3';
import {
  type ChartTool, ChartError, INK, MAX_SERIES, OTHER, cap, colorMap, distinct, fmt, frame, labels, natural, numbers,
  rowsOf, str, strs, tip, xAxis, yAxis, seqInterp, clipLabel, axisValues,
} from './core.ts';

const TITLE = { type: 'string', description: 'Chart title.' } as const;

export const splom: ChartTool = {
  name: 'chart_scatterplot_matrix',
  title: 'Scatterplot matrix',
  gallery: 'https://observablehq.com/@d3/splom/2',
  description: 'A grid of scatterplots for every pair of 2–6 numeric columns (diagonal: column names), with dots optionally colored by a category: shows pairwise correlations and clusters. One row per observation; rows with a null in any chosen column are dropped. At most 3000 rows.',
  params: {
    data: { type: 'string', description: 'Handle with one row per observation.' },
    columns: { type: 'array', items: { type: 'string' }, description: '2 to 6 numeric columns.' },
    color: { type: 'string', description: `Optional category column (at most ${MAX_SERIES} values).` },
    title: TITLE,
  },
  required: ['data', 'columns'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    cap(rows.length, 3000, 'rows', 'Sample first (USING SAMPLE 3000).');
    const cols = strs(input, 'columns')!;
    if (cols.length < 2 || cols.length > 6) throw new ChartError('columns must list 2 to 6 numeric columns');
    const vals = cols.map((c) => numbers(rows, c, 'columns').values);
    const cs = input.color ? labels(rows, str(input, 'color'), 'color') : rows.map(() => '');
    const keep = rows.map((_, i) => i).filter((i) => vals.every((v) => v[i] !== null));
    const cats = natural(distinct(keep.map((i) => cs[i])));
    cap(cats.length, MAX_SERIES, 'color categories', 'Fold small categories into "Other".');
    const color = colorMap(cats);
    const size = 660, pad = 14, n = cols.length, cell = (size - pad * (n - 1)) / n;
    const f = frame(doc, { title: input.title, width: size + 100, height: size + 120, legend: input.color ? cats.map((c) => ({ name: c, color: color(c) })) : undefined, margin: { left: 70, bottom: 40 } });
    const scales = vals.map((v) => d3.scaleLinear(d3.extent(keep, (i) => v[i]!) as [number, number], [pad / 2, cell - pad / 2]).nice());
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const g = f.g.append('g').attr('transform', `translate(${c * (cell + pad)},${r * (cell + pad)})`);
      g.append('rect').attr('width', cell).attr('height', cell).attr('fill', 'none').attr('stroke', INK.grid);
      if (r === c) {
        g.append('text').attr('x', cell / 2).attr('y', cell / 2).attr('text-anchor', 'middle').attr('dy', '0.35em').attr('font-weight', 600).text(clipLabel(cols[c], 22));
        continue;
      }
      const xs = scales[c], ys = scales[r].copy().range([cell - pad / 2, pad / 2]);
      g.selectAll('circle').data(keep).join('circle').attr('cx', (i) => xs(vals[c][i]!)).attr('cy', (i) => ys(vals[r][i]!)).attr('r', 2.2)
        .attr('fill', (i) => (input.color ? color(cs[i]) : '#2a78d6')).attr('fill-opacity', 0.7);
    }
    // Axes along the left and bottom edges, including for the diagonal cells.
    for (let k = 0; k < n; k++) {
      f.g.append('g').attr('transform', `translate(${k * (cell + pad)},${n * cell + (n - 1) * pad})`).call(d3.axisBottom(scales[k]).ticks(4).tickFormat((v) => fmt(+v))).selectAll('text').attr('fill', INK.secondary);
      f.g.append('g').attr('transform', `translate(0,${k * (cell + pad)})`).call(d3.axisLeft(scales[k].copy().range([cell - pad / 2, pad / 2])).ticks(4).tickFormat((v) => fmt(+v))).selectAll('text').attr('fill', INK.secondary);
    }
    return { svg: f.svg.node()!, summary: `${n}×${n} matrix of ${keep.length} observations${rows.length - keep.length ? ` (${rows.length - keep.length} rows with nulls dropped)` : ''}` };
  },
};

export const connectedScatter: ChartTool = {
  name: 'chart_connected_scatter',
  title: 'Connected scatterplot',
  gallery: 'https://observablehq.com/@d3/connected-scatterplot/2',
  description: `Points of two numeric measures (x, y) joined in order (e.g. by year) so the path shows how the pair evolved together, with an arrow at the end. Optional series draws one path per series (at most ${MAX_SERIES}); label names the points (e.g. the year) at the ends and every few steps. One row per (series, order).`,
  params: {
    data: { type: 'string', description: 'Handle with one row per point.' },
    x: { type: 'string', description: 'Numeric column for x.' },
    y: { type: 'string', description: 'Numeric column for y.' },
    order: { type: 'string', description: 'Column (dates or numbers) giving the order to connect points.' },
    series: { type: 'string', description: 'Optional column: one path per series.' },
    label: { type: 'string', description: 'Optional column to label points with (defaults to order).' },
    log_x: { type: 'boolean', description: 'Log scale x.' },
    log_y: { type: 'boolean', description: 'Log scale y.' },
    title: TITLE,
  },
  required: ['data', 'x', 'y', 'order'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const xc = str(input, 'x'), yc = str(input, 'y'), oc = str(input, 'order');
    const xv = numbers(rows, xc, 'x').values, yv = numbers(rows, yc, 'y').values;
    const ov = axisValues(rows, oc, 'order').values;
    const sv = input.series ? labels(rows, str(input, 'series'), 'series') : rows.map(() => '');
    const lv = labels(rows, input.label ?? oc, 'label');
    const pts = rows.map((_, i) => ({ x: xv[i], y: yv[i], o: +ov[i], s: sv[i], l: lv[i] })).filter((p) => p.x !== null && p.y !== null) as { x: number; y: number; o: number; s: string; l: string }[];
    const by = d3.group(pts.sort((a, b) => a.o - b.o), (p) => p.s);
    cap(by.size, MAX_SERIES, 'series', 'Filter to fewer series.');
    for (const [s, ps] of by) {
      const seen = new Set<number>();
      for (const p of ps) { if (seen.has(p.o)) throw new ChartError(`series ${JSON.stringify(s || '(all)')} has more than one row at ${oc} = ${p.l}`, 'Aggregate to one row per series and order first (GROUP BY).'); seen.add(p.o); }
    }
    const names = [...by.keys()];
    const color = colorMap(names);
    const f = frame(doc, { title: input.title, legend: input.series ? names.map((n) => ({ name: n, color: color(n) })) : undefined, margin: { left: 64, bottom: 44, right: 110 } });
    const xs = (input.log_x ? d3.scaleLog() : d3.scaleLinear()).domain(d3.extent(pts, (p) => p.x) as [number, number]).range([0, f.w]).nice();
    const ys = (input.log_y ? d3.scaleLog() : d3.scaleLinear()).domain(d3.extent(pts, (p) => p.y) as [number, number]).range([f.h, 0]).nice();
    xAxis(f, xs, { format: (v: number) => fmt(v), label: xc });
    yAxis(f, ys, { format: (v: number) => fmt(v), label: yc });
    const defs = f.svg.append('defs');
    for (const [s, ps] of by) {
      const c = input.series ? color(s) : '#2a78d6';
      const id = `arrow${names.indexOf(s)}`;
      defs.append('marker').attr('id', id).attr('viewBox', '0 0 10 10').attr('refX', 8).attr('refY', 5).attr('markerWidth', 7).attr('markerHeight', 7).attr('orient', 'auto')
        .append('path').attr('d', 'M0,0L10,5L0,10z').attr('fill', c);
      f.g.append('path').datum(ps).attr('fill', 'none').attr('stroke', c).attr('stroke-width', 2).attr('marker-end', `url(#${id})`)
        .attr('d', d3.line<any>().x((p) => xs(p.x)).y((p) => ys(p.y)));
      const dots = f.g.append('g').selectAll('circle').data(ps).join('circle').attr('cx', (p) => xs(p.x)).attr('cy', (p) => ys(p.y)).attr('r', 3.5).attr('fill', INK.surface).attr('stroke', c).attr('stroke-width', 1.5);
      tip(dots, (p) => `${s ? s + ' · ' : ''}${p.l}: ${xc} ${fmt(p.x)}, ${yc} ${fmt(p.y)}`);
      const step = Math.max(1, Math.ceil(ps.length / (by.size > 3 ? 3 : 6)));
      ps.forEach((p, i) => {
        if (i === 0 || i === ps.length - 1 || i % step === 0) {
          f.g.append('text').attr('x', xs(p.x) + 6).attr('y', ys(p.y) - 6).attr('font-size', 9.5).attr('fill', INK.secondary).text(`${by.size > 1 && (i === 0 || i === ps.length - 1) ? clipLabel(s, 14) + ' ' : ''}${p.l}`);
        }
      });
    }
    return { svg: f.svg.node()!, summary: `${by.size} path(s), ${pts.length} points ordered by ${oc}` };
  },
};

export const parallelCoordinates: ChartTool = {
  name: 'chart_parallel_coordinates',
  title: 'Parallel coordinates',
  gallery: 'https://observablehq.com/@d3/parallel-coordinates',
  description: 'One polyline per row across 2–10 vertical axes (one per numeric column), colored by a category or a numeric column: shows multivariate patterns, trade-offs (crossing lines = negative correlation) and clusters. At most 1500 rows; rows with nulls in the chosen dimensions are dropped.',
  params: {
    data: { type: 'string', description: 'Handle with one row per item.' },
    dimensions: { type: 'array', items: { type: 'string' }, description: '2 to 10 numeric columns, in axis order.' },
    color: { type: 'string', description: `Optional column to color lines by: a category (at most ${MAX_SERIES} values) or a number.` },
    title: TITLE,
  },
  required: ['data', 'dimensions'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    cap(rows.length, 1500, 'rows', 'Sample or filter first.');
    const dims = strs(input, 'dimensions')!;
    if (dims.length < 2 || dims.length > 10) throw new ChartError('dimensions must list 2 to 10 numeric columns');
    const vals = dims.map((d) => numbers(rows, d, 'dimensions').values);
    const keep = rows.map((_, i) => i).filter((i) => vals.every((v) => v[i] !== null));
    let colorOf: (i: number) => string = () => '#2a78d6';
    let legendItems: { name: string; color: string }[] | undefined;
    let colorNote = '';
    if (input.color) {
      const cc = str(input, 'color');
      const raw = rows[keep[0]]?.[cc];
      if (typeof raw === 'number') {
        const cv = numbers(rows, cc, 'color').values;
        const ext = d3.extent(keep, (i) => cv[i]!) as [number, number];
        colorOf = (i) => (cv[i] === null ? OTHER : seqInterp(0.15 + 0.85 * ((cv[i]! - ext[0]) / (ext[1] - ext[0] || 1))));
        colorNote = `, colored light→dark by ${cc} (${fmt(ext[0])}–${fmt(ext[1])})`;
      } else {
        const cs = labels(rows, cc, 'color');
        const cats = natural(distinct(keep.map((i) => cs[i])));
        cap(cats.length, MAX_SERIES, 'color categories', 'Fold small categories into "Other" or color by a number.');
        const cm = colorMap(cats);
        colorOf = (i) => cm(cs[i]);
        legendItems = cats.map((c) => ({ name: c, color: cm(c) }));
      }
    }
    const f = frame(doc, { title: input.title, legend: legendItems, margin: { top: 30, left: 40, right: 40, bottom: 20 } });
    const xs = d3.scalePoint(dims, [0, f.w]);
    const ys = vals.map((v) => d3.scaleLinear(d3.extent(keep, (i) => v[i]!) as [number, number], [f.h, 0]).nice());
    f.g.append('g').attr('fill', 'none').attr('stroke-width', 1).attr('stroke-opacity', 0.45).selectAll('path').data(keep).join('path')
      .attr('stroke', colorOf).attr('d', (i) => d3.line()(dims.map((d, k) => [xs(d)!, ys[k](vals[k][i]!)]))!);
    dims.forEach((d, k) => {
      const ax = f.g.append('g').attr('transform', `translate(${xs(d)},0)`).call(d3.axisLeft(ys[k]).ticks(5).tickFormat((v) => fmt(+v)));
      ax.selectAll('text').attr('fill', INK.secondary).attr('stroke', INK.surface).attr('stroke-width', 3).attr('paint-order', 'stroke');
      ax.append('text').attr('y', -10).attr('text-anchor', 'middle').attr('fill', INK.primary).attr('font-weight', 600).text(clipLabel(d, 18));
    });
    return { svg: f.svg.node()!, summary: `${keep.length} lines across ${dims.length} axes${colorNote}${rows.length - keep.length ? `; ${rows.length - keep.length} rows with nulls dropped` : ''}` };
  },
};
