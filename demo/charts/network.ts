import * as d3 from 'd3';
import { sankey as d3sankey, sankeyLinkHorizontal, sankeyLeft } from 'd3-sankey';
import {
  type ChartTool, ChartError, INK, MAX_SERIES, OTHER, SERIES, cap, colorMap, distinct, fmt, frame, key, labels, numbers,
  rowsOf, str, tip, unique, seqInterp, clipLabel,
} from './core.ts';

const TITLE = { type: 'string', description: 'Chart title.' } as const;

export const treemap: ChartTool = {
  name: 'chart_treemap',
  title: 'Treemap',
  gallery: 'https://observablehq.com/@d3/treemap/2',
  description: 'Nested rectangles sized by value: a hierarchy given as one row per leaf with a delimited path (e.g. "flare/vis/axis/Axis"). Rectangles are colored by top-level branch, or by a numeric color column (light→dark) to show a second measure. Leaves must be unique; a path must not also be a prefix of another path. At most 5000 leaves.',
  params: {
    data: { type: 'string', description: 'Handle with one row per leaf.' },
    path: { type: 'string', description: 'Column with the leaf path, segments separated by sep.' },
    value: { type: 'string', description: 'Non-negative numeric column for area.' },
    sep: { type: 'string', description: 'Path separator (default "/").' },
    color: { type: 'string', description: 'Optional numeric column for color (light→dark). Default: color by top-level branch.' },
    title: TITLE,
  },
  required: ['data', 'path', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    cap(rows.length, 5000, 'leaves', 'Aggregate to a shallower level first.');
    const pc = str(input, 'path'), sep = input.sep ?? '/';
    const ps = labels(rows, pc, 'path');
    const { values } = numbers(rows, str(input, 'value'), 'value');
    if (values.some((v) => v !== null && v < 0)) throw new ChartError('values must be non-negative');
    const cv = input.color ? numbers(rows, str(input, 'color'), 'color').values : undefined;
    unique(ps, 'paths', [pc]);
    if (!ps.some((p) => p.includes(sep))) throw new ChartError(`no path contains the separator ${JSON.stringify(sep)}`, `e.g. ${JSON.stringify(ps[0])}. Set sep, or build paths like 'root${sep}branch${sep}leaf' first.`);
    const set = new Set(ps);
    const inner = ps.find((p) => { const parts = p.split(sep); return parts.slice(1).some((_, i) => set.has(parts.slice(0, i + 1).join(sep))); });
    if (inner) throw new ChartError(`path ${JSON.stringify(inner)} has an ancestor that is also a leaf row`, 'Every row must be a leaf: drop rows for inner nodes, or give them a distinct leaf name.');
    const leaves = ps.map((p, i) => ({ path: p, v: values[i] ?? 0, c: cv?.[i] ?? null }));
    const root = d3.stratify<typeof leaves[0]>().path((d) => d.path.split(sep).join('/'))(leaves.map((l) => ({ ...l, path: '/' + l.path.split(sep).join('/') })) as any);
    const h = d3.hierarchy(root as any).sum((d: any) => (d.children ? 0 : d.data?.v ?? 0)).sort((a, b) => b.value! - a.value!);
    // Skip a single shared root segment.
    const top = h.children?.length === 1 && h.children[0].children ? h.children[0] : h;
    const branches = (top.children ?? []).map((c: any) => c.data.id.split('/').pop());
    const cm = colorMap(branches.slice(0, MAX_SERIES));
    const f = frame(doc, {
      title: input.title, width: 900, height: 620,
      legend: input.color ? undefined : branches.slice(0, MAX_SERIES).map((b: string) => ({ name: b, color: cm(b) })).concat(branches.length > MAX_SERIES ? [{ name: 'other branches', color: OTHER }] : []),
      margin: { left: 16, right: 16, bottom: 16, top: input.color ? 22 : 10 },
    });
    d3.treemap<any>().size([f.w, f.h]).paddingInner(1).paddingTop((n) => (n.depth > top.depth && n.children ? 13 : 1)).round(true)(top as any);
    const branchOf = (n: any) => { let a = n; while (a.parent && a.parent !== top) a = a.parent; return a.data.id.split('/').pop(); };
    const cext = cv ? (d3.extent(cv.filter((v) => v !== null) as number[]) as [number, number]) : [0, 1];
    const fill = (n: any) => (cv ? (n.data.data?.c === null || n.data.data?.c === undefined ? OTHER : seqInterp(0.1 + 0.9 * ((n.data.data.c - cext[0]) / (cext[1] - cext[0] || 1)))) : cm(branchOf(n)));
    const nodes = top.descendants().filter((n: any) => n !== top);
    const g = f.g.selectAll('g').data(nodes).join('g').attr('transform', (n: any) => `translate(${n.x0},${n.y0})`);
    g.filter((n: any) => !n.children).append('rect').attr('width', (n: any) => Math.max(0, n.x1 - n.x0)).attr('height', (n: any) => Math.max(0, n.y1 - n.y0)).attr('fill', fill).attr('fill-opacity', cv ? 1 : 0.85);
    g.filter((n: any) => !!n.children).append('rect').attr('width', (n: any) => n.x1 - n.x0).attr('height', (n: any) => n.y1 - n.y0).attr('fill', 'none').attr('stroke', INK.axis);
    tip(g, (n: any) => `${n.data.id.slice(1).split('/').join(sep)}\n${fmt(n.value)}${n.data.data?.c != null ? `, color ${fmt(n.data.data.c)}` : ''}`);
    g.filter((n: any) => !!n.children && n.x1 - n.x0 > 40).append('text').attr('x', 3).attr('y', 10).attr('font-size', 9.5).attr('font-weight', 600).attr('fill', INK.primary)
      .text((n: any) => clipLabel(n.data.id.split('/').pop(), Math.floor((n.x1 - n.x0) / 6)));
    g.filter((n: any) => !n.children && n.x1 - n.x0 > 34 && n.y1 - n.y0 > 14).append('text').attr('x', 3).attr('y', 11).attr('font-size', 9).attr('fill', (n: any) => (cv && (n.data.data?.c - cext[0]) / (cext[1] - cext[0] || 1) < 0.45 ? INK.primary : '#fff'))
      .text((n: any) => clipLabel(n.data.id.split('/').pop(), Math.floor((n.x1 - n.x0) / 5.6)));
    if (cv) {
      const kg = f.svg.append('g').attr('transform', `translate(${f.width - 260},${f.margin.top - 20})`);
      d3.range(10).forEach((i) => kg.append('rect').attr('x', 80 + i * 14).attr('width', 14).attr('height', 9).attr('fill', seqInterp(0.1 + 0.9 * (i / 9))));
      kg.append('text').attr('x', 74).attr('y', 8).attr('text-anchor', 'end').attr('font-size', 9.5).attr('fill', INK.secondary).text(`${input.color} ${fmt(cext[0])}`);
      kg.append('text').attr('x', 226).attr('y', 8).attr('font-size', 9.5).attr('fill', INK.secondary).text(fmt(cext[1]));
    }
    return { svg: f.svg.node()!, summary: `${rows.length} leaves under ${branches.length} top-level branches; total ${fmt(top.value!)}` };
  },
};

export const sankey: ChartTool = {
  name: 'chart_sankey',
  title: 'Sankey diagram',
  gallery: 'https://observablehq.com/@d3/sankey/2',
  description: 'Flows between nodes as bands whose width is the flow value, laid out left to right. One row per (source, target) link with a positive value. The graph must be acyclic: for step-by-step journeys (where a page can recur), make node names unique per step, e.g. "2: /cart", and give exits per-step names too (e.g. "3: (left)") so they sit beside the step they leave. At most 80 nodes.',
  params: {
    data: { type: 'string', description: 'Handle with one row per link.' },
    source: { type: 'string', description: 'Column with the source node name.' },
    target: { type: 'string', description: 'Column with the target node name.' },
    value: { type: 'string', description: 'Positive numeric column (flow size).' },
    title: TITLE,
  },
  required: ['data', 'source', 'target', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const sc = str(input, 'source'), tc = str(input, 'target');
    const ss = labels(rows, sc, 'source'), ts = labels(rows, tc, 'target');
    const { values } = numbers(rows, str(input, 'value'), 'value');
    unique(ss.map((s, i) => key(s, ts[i])), 'source / target pairs', [sc, tc]);
    const self = ss.findIndex((s, i) => s === ts[i]);
    if (self >= 0) throw new ChartError(`link from ${JSON.stringify(ss[self])} to itself`, 'Sankey links must go between different nodes; drop self-links or name nodes per step.');
    const names = distinct([...ss, ...ts]);
    cap(names.length, 80, 'nodes', 'Group rare nodes into "Other" first.');
    const links = rows.map((_, i) => ({ source: ss[i], target: ts[i], value: values[i] ?? 0 })).filter((l) => l.value > 0);
    // Cycle check with a clear message (d3-sankey's own is "circular link").
    const adj = d3.group(links, (l) => l.source);
    const state = new Map<string, number>();
    const visit = (n: string, path: string[]): string[] | null => {
      if (state.get(n) === 1) return [...path.slice(path.indexOf(n)), n];
      if (state.get(n) === 2) return null;
      state.set(n, 1);
      for (const l of adj.get(n) ?? []) { const c = visit(l.target, [...path, n]); if (c) return c; }
      state.set(n, 2);
      return null;
    };
    for (const n of names) { const c = visit(n, []); if (c) throw new ChartError(`the links form a cycle: ${c.map((x) => JSON.stringify(x)).join(' → ')}`, 'Sankey needs an acyclic graph. For journeys, prefix node names with the step number (e.g. "1: /home", "2: /search") so each step is its own column.'); }
    const f = frame(doc, { title: input.title, width: 960, height: 600, margin: { left: 16, right: 16, bottom: 16 } });
    const graph = d3sankey<any, any>().nodeId((d: any) => d.name).nodeAlign(sankeyLeft).nodeWidth(14).nodePadding(10).extent([[0, 0], [f.w, f.h]])({ nodes: names.map((name) => ({ name })), links: links.map((l) => ({ ...l })) });
    const cols = distinct(graph.nodes.map((n: any) => n.name.replace(/^\s*\d+\s*[:.)-]\s*/, '')));
    const color = (n: string) => { const i = cols.indexOf(n.replace(/^\s*\d+\s*[:.)-]\s*/, '')); return i < MAX_SERIES ? SERIES[i] : OTHER; };
    const lg = f.g.append('g').attr('fill', 'none').selectAll('path').data(graph.links).join('path').attr('d', sankeyLinkHorizontal())
      .attr('stroke', (l: any) => color(l.source.name)).attr('stroke-opacity', 0.35).attr('stroke-width', (l: any) => Math.max(1, l.width));
    tip(lg, (l: any) => `${l.source.name} → ${l.target.name}: ${fmt(l.value)}`);
    const ng = f.g.append('g').selectAll('rect').data(graph.nodes).join('rect').attr('x', (n: any) => n.x0).attr('y', (n: any) => n.y0).attr('width', (n: any) => n.x1 - n.x0)
      .attr('height', (n: any) => Math.max(1, n.y1 - n.y0)).attr('fill', (n: any) => color(n.name));
    tip(ng, (n: any) => `${n.name}: ${fmt(n.value)}`);
    f.g.append('g').selectAll('text').data(graph.nodes.filter((n: any) => n.y1 - n.y0 > 6)).join('text')
      .attr('x', (n: any) => (n.x0 < f.w / 2 ? n.x1 + 6 : n.x0 - 6)).attr('y', (n: any) => (n.y0 + n.y1) / 2).attr('dy', '0.35em')
      .attr('text-anchor', (n: any) => (n.x0 < f.w / 2 ? 'start' : 'end')).attr('font-size', 10.5).attr('stroke', INK.surface).attr('stroke-width', 3).attr('paint-order', 'stroke')
      .text((n: any) => `${clipLabel(n.name, 28)} ${fmt(n.value)}`);
    return { svg: f.svg.node()!, summary: `${graph.nodes.length} nodes, ${graph.links.length} links, ${d3.max(graph.nodes, (n: any) => n.depth as number)! + 1} columns` };
  },
};

export const chord: ChartTool = {
  name: 'chart_chord',
  title: 'Chord diagram',
  gallery: 'https://observablehq.com/@d3/chord-diagram/2',
  description: 'Relationships among a set of groups arranged on a circle: ribbons connect pairs of groups with width ∝ flow. One row per (source, target) pair with a non-negative value; directed (default) treats each row as source→target, so give both directions for two-way flows. Rows where source = target are drawn as self-ribbons. Between 2 and 30 groups.',
  params: {
    data: { type: 'string', description: 'Handle with one row per (source, target) pair.' },
    source: { type: 'string', description: 'Column with the source group.' },
    target: { type: 'string', description: 'Column with the target group.' },
    value: { type: 'string', description: 'Non-negative numeric column.' },
    directed: { type: 'boolean', description: 'Directed flows (default true). False: each row is an undirected weight between the two groups.' },
    title: TITLE,
  },
  required: ['data', 'source', 'target', 'value'],
  handles: ['data'],
  render(input, data, doc) {
    const rows = rowsOf(data, 'data');
    const sc = str(input, 'source'), tc = str(input, 'target');
    const ss = labels(rows, sc, 'source'), ts = labels(rows, tc, 'target');
    const { values } = numbers(rows, str(input, 'value'), 'value');
    unique(ss.map((s, i) => key(s, ts[i])), 'source / target pairs', [sc, tc]);
    const names = distinct([...ss, ...ts]).sort();
    cap(names.length, 30, 'groups', 'Aggregate to coarser groups first (e.g. the top-level package).');
    if (names.length < 2) throw new ChartError('need at least 2 groups');
    const idx = new Map(names.map((n, i) => [n, i]));
    const m = names.map(() => names.map(() => 0));
    rows.forEach((_, i) => {
      const v = values[i] ?? 0;
      if (v < 0) throw new ChartError('values must be non-negative');
      m[idx.get(ss[i])!][idx.get(ts[i])!] += v;
      if (input.directed === false && ss[i] !== ts[i]) m[idx.get(ts[i])!][idx.get(ss[i])!] += v;
    });
    const size = 640;
    const f = frame(doc, { title: input.title, width: size + 160, height: size + 70, margin: { left: 80, right: 80, bottom: 10 } });
    const outer = Math.min(f.w, f.h) / 2 - 70, inner = outer - 12;
    const chords = (input.directed === false ? d3.chord() : d3.chordDirected()).padAngle(10 / inner).sortSubgroups(d3.descending)(m);
    const g = f.g.append('g').attr('transform', `translate(${f.w / 2},${f.h / 2})`);
    const color = (i: number) => (i < MAX_SERIES ? SERIES[i] : d3.interpolateRgb(SERIES[i % MAX_SERIES], '#ffffff')(0.45));
    const ordered = chords.groups.map((gr) => gr.index).sort((a, b) => chords.groups[b].value - chords.groups[a].value);
    const rank = new Map(ordered.map((ix, r) => [ix, r]));
    const col = (i: number) => (rank.get(i)! < MAX_SERIES ? SERIES[rank.get(i)!] : OTHER);
    void color;
    const rib = g.append('g').attr('fill-opacity', 0.7).selectAll('path').data(chords).join('path')
      .attr('d', (input.directed === false ? d3.ribbon() : d3.ribbonArrow()).radius(inner - 1) as any).attr('fill', (c) => col(c.source.index)).attr('stroke', INK.surface).attr('stroke-width', 0.5);
    tip(rib, (c) => `${names[c.source.index]} → ${names[c.target.index]}: ${fmt(c.source.value)}${input.directed === false ? '' : `\n${names[c.target.index]} → ${names[c.source.index]}: ${fmt(m[c.target.index][c.source.index])}`}`);
    const gg = g.append('g').selectAll('g').data(chords.groups).join('g');
    gg.append('path').attr('d', d3.arc<any>().innerRadius(inner).outerRadius(outer) as any).attr('fill', (d) => col(d.index));
    tip(gg, (d) => {
      const out = d3.sum(m[d.index]), inn = d3.sum(m, (r) => r[d.index]);
      return `${names[d.index]}: ${input.directed === false ? fmt(out) : `out ${fmt(out)}, in ${fmt(inn)}`}`;
    });
    gg.append('text').each((d: any) => { d.angle = (d.startAngle + d.endAngle) / 2; })
      .attr('dy', '0.35em').attr('transform', (d: any) => `rotate(${(d.angle * 180) / Math.PI - 90}) translate(${outer + 6}) ${d.angle > Math.PI ? 'rotate(180)' : ''}`)
      .attr('text-anchor', (d: any) => (d.angle > Math.PI ? 'end' : null)).attr('font-size', 10.5).attr('fill', INK.primary).text((d) => clipLabel(names[d.index], 20));
    const total = d3.sum(m.flat());
    const self = d3.sum(names.map((_, i) => m[i][i]));
    const notes = self > total * 0.3 ? [`${Math.round((self / total) * 100)}% of the flow is self-links (source = target); filter them out to see the links between groups`] : [];
    return { notes, svg: f.svg.node()!, summary: `${names.length} groups, ${chords.length} ribbons, total flow ${fmt(total)}${input.directed === false ? ' (undirected)' : ' (directed; arrowheads point at targets)'}` };
  },
};

export const forceGraph: ChartTool = {
  name: 'chart_force_graph',
  title: 'Force-directed graph',
  gallery: 'https://observablehq.com/@d3/force-directed-graph/2',
  description: 'A network laid out by a force simulation: linked nodes pull together, so communities and bridges become visible. Takes a links handle (one row per edge: source, target, optional weight) and an optional nodes handle (one row per node: id, optional group for color, optional size). Node ids in links must exist in nodes when nodes is given. Labels the largest nodes. At most 600 nodes and 3000 links.',
  params: {
    links: { type: 'string', description: 'Handle with one row per edge.' },
    source: { type: 'string', description: 'Links column with the source node id (default "source").' },
    target: { type: 'string', description: 'Links column with the target node id (default "target").' },
    weight: { type: 'string', description: 'Optional links column: numeric edge weight (thicker, stronger edges).' },
    nodes: { type: 'string', description: 'Optional handle with one row per node.' },
    id: { type: 'string', description: 'Nodes column with the id (default "id").' },
    group: { type: 'string', description: `Optional nodes column: category for color (at most ${MAX_SERIES} colored; the rest gray).` },
    size: { type: 'string', description: 'Optional nodes column: numeric node size. Default: node degree.' },
    labels: { type: 'number', description: 'How many of the largest nodes to label (default 15).' },
    title: TITLE,
  },
  required: ['links'],
  handles: ['links', 'nodes'],
  render(input, data, doc) {
    const lrows = rowsOf(data, 'links');
    cap(lrows.length, 3000, 'links', 'Filter weak links first (e.g. weight >= 2).');
    const sc = str(input, 'source', 'source'), tc = str(input, 'target', 'target');
    const ls = labels(lrows, sc, 'source'), lt = labels(lrows, tc, 'target');
    const w = input.weight ? numbers(lrows, str(input, 'weight'), 'weight').values : lrows.map(() => 1);
    let nodes: { id: string; group: string; size: number | null }[];
    if (input.nodes) {
      const nrows = rowsOf(data, 'nodes');
      const ic = str(input, 'id', 'id');
      const ids = labels(nrows, ic, 'id');
      unique(ids, 'node ids', [ic]);
      const gs = input.group ? labels(nrows, str(input, 'group'), 'group') : nrows.map(() => '');
      const sz = input.size ? numbers(nrows, str(input, 'size'), 'size').values : nrows.map(() => null);
      nodes = ids.map((id, i) => ({ id, group: gs[i], size: sz[i] }));
      const known = new Set(ids);
      const missing = distinct([...ls, ...lt].filter((x) => !known.has(x)));
      if (missing.length) throw new ChartError(`${missing.length} link endpoints are not in nodes, e.g. ${missing.slice(0, 3).map((x) => JSON.stringify(x)).join(', ')}`, 'Make link source/target values match the nodes id column (same spelling and type).');
    } else {
      if (input.group || input.size) throw new ChartError('group and size need a nodes handle');
      nodes = distinct([...ls, ...lt]).map((id) => ({ id, group: '', size: null }));
    }
    cap(nodes.length, 600, 'nodes', 'Filter to the largest component or top nodes first.');
    const deg = new Map<string, number>();
    ls.forEach((s, i) => { deg.set(s, (deg.get(s) ?? 0) + 1); deg.set(lt[i], (deg.get(lt[i]) ?? 0) + 1); });
    const groups = distinct(nodes.map((n) => n.group));
    const gcount = d3.rollup(nodes, (v) => v.length, (n) => n.group);
    const byCount = [...groups].sort((a, b) => gcount.get(b)! - gcount.get(a)!);
    const color = colorMap(byCount.slice(0, MAX_SERIES));
    const f = frame(doc, { title: input.title, width: 900, height: 680, legend: input.group ? byCount.slice(0, MAX_SERIES).map((g) => ({ name: g, color: color(g) })).concat(groups.length > MAX_SERIES ? [{ name: 'other groups', color: OTHER }] : []) : undefined, margin: { left: 10, right: 10, bottom: 10 } });
    const sim: any[] = nodes.map((n) => ({ ...n, deg: deg.get(n.id) ?? 0 }));
    const sizeOf = (n: any) => (n.size ?? n.deg);
    const rs = d3.scaleSqrt([0, d3.max(sim, sizeOf) || 1], [2.5, 14]);
    const wmax = d3.max(w as number[]) || 1;
    const links = ls.map((s, i) => ({ source: s, target: lt[i], w: w[i] ?? 1 }));
    const simulation = d3.forceSimulation(sim)
      .force('link', d3.forceLink(links).id((d: any) => d.id).strength((l: any) => 0.15 + 0.6 * (l.w / wmax)))
      .force('charge', d3.forceManyBody().strength(-60))
      .force('collide', d3.forceCollide((n: any) => rs(sizeOf(n)) + 1.5))
      .force('x', d3.forceX(0).strength(0.06)).force('y', d3.forceY(0).strength(0.08))
      .stop();
    for (let i = 0; i < 400; i++) simulation.tick();
    const xe = d3.extent(sim, (n) => n.x) as [number, number], ye = d3.extent(sim, (n) => n.y) as [number, number];
    const k = Math.min(f.w / (xe[1] - xe[0] + 40), f.h / (ye[1] - ye[0] + 40));
    const X = (x: number) => f.w / 2 + (x - (xe[0] + xe[1]) / 2) * k, Y = (y: number) => f.h / 2 + (y - (ye[0] + ye[1]) / 2) * k;
    f.g.append('g').attr('stroke', INK.muted).attr('stroke-opacity', 0.5).selectAll('line').data(links).join('line')
      .attr('x1', (l: any) => X(l.source.x)).attr('y1', (l: any) => Y(l.source.y)).attr('x2', (l: any) => X(l.target.x)).attr('y2', (l: any) => Y(l.target.y))
      .attr('stroke-width', (l) => 0.6 + 2.4 * Math.sqrt(l.w / wmax));
    const nd = f.g.append('g').selectAll('circle').data(sim).join('circle').attr('cx', (n) => X(n.x)).attr('cy', (n) => Y(n.y)).attr('r', (n) => rs(sizeOf(n)))
      .attr('fill', (n) => (input.group ? color(n.group) : '#2a78d6')).attr('stroke', INK.surface).attr('stroke-width', 1.2);
    tip(nd, (n) => `${n.id}${n.group ? ` (${n.group})` : ''}: degree ${n.deg}${n.size !== null ? `, size ${fmt(n.size)}` : ''}`);
    const top = [...sim].sort((a, b) => sizeOf(b) - sizeOf(a)).slice(0, input.labels ?? 15);
    f.g.append('g').selectAll('text').data(top).join('text').attr('x', (n) => X(n.x)).attr('y', (n) => Y(n.y) - rs(sizeOf(n)) - 3).attr('text-anchor', 'middle')
      .attr('font-size', 10).attr('stroke', INK.surface).attr('stroke-width', 3).attr('paint-order', 'stroke').text((n) => clipLabel(n.id, 20));
    return { svg: f.svg.node()!, summary: `${sim.length} nodes, ${links.length} links${input.group ? `, ${groups.length} groups` : ''}; node size = ${input.size ? input.size : 'degree'}` };
  },
};
