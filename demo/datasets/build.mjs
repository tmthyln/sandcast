// Generates the playground datasets in demo/datasets/data/. Deterministic (seeded).
//
//   node demo/datasets/build.mjs <path to vega-datasets/data>
//
// Real datasets come from vega-datasets 2.11.0 (`npm pack vega-datasets@2.11.0`), the same
// sources the d3 gallery uses; they are reshaped into awkward-but-realistic formats on
// purpose, so that answering questions about them needs transformation first. Synthetic
// datasets have patterns planted in them (see README.md).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const vega = process.argv[2];
if (!vega) { console.error('usage: node demo/datasets/build.mjs <vega-datasets/data dir>'); process.exit(1); }
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
mkdirSync(out, { recursive: true });
const readV = (f) => readFileSync(path.join(vega, f), 'utf8');
const json = (f) => JSON.parse(readV(f));
const write = (f, s) => { writeFileSync(path.join(out, f), s); console.log(`${f}: ${(s.length / 1024).toFixed(0)} KB`); };

// ---------------------------------------------------------------- rng
let seed = 20261208;
const rand = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const normal = () => { let u = 0; while (!u) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const weighted = (pairs) => { const t = pairs.reduce((s, [, w]) => s + w, 0); let r = rand() * t; for (const [v, w] of pairs) { if ((r -= w) <= 0) return v; } return pairs[pairs.length - 1][0]; };
const shuffle = (xs) => { for (let i = xs.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [xs[i], xs[j]] = [xs[j], xs[i]]; } return xs; };
const pad = (n, w = 2) => String(n).padStart(w, '0');
const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const csv = (header, rows) => [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n') + '\n';

// ---------------------------------------------------------------- 1. industry unemployment (BLS), wide
{
  const rows = json('unemployment-across-industries.json');
  const months = [...new Set(rows.map((r) => `${r.year}-${pad(r.month)}`))].sort();
  const inds = [...new Set(rows.map((r) => r.series))];
  const cell = new Map(rows.map((r) => [`${r.series}|${r.year}-${pad(r.month)}`, r]));
  write('industry_unemployment.csv', csv(['Industry', ...months], inds.map((i) => [i, ...months.map((m) => { const r = cell.get(`${i}|${m}`); return r ? `${r.count} (${r.rate}%)` : ''; })])));
}

// ---------------------------------------------------------------- 2. penguins, nested by island and colony
{
  const rows = json('penguins.json');
  const latin = { Adelie: 'Adelie Penguin (Pygoscelis adeliae)', Chinstrap: 'Chinstrap penguin (Pygoscelis antarctica)', Gentoo: 'Gentoo penguin (Pygoscelis papua)' };
  const islands = {};
  let n = 0;
  for (const r of rows) {
    n++;
    const isl = (islands[r.Island] ??= {});
    const col = (isl[r.Species] ??= []);
    const L = r['Beak Length (mm)'], D = r['Beak Depth (mm)'];
    col.push({
      band: `${r.Island.slice(0, 2).toUpperCase()}-${pad(n, 3)}`,
      bill: L == null ? 'n/a' : `${L} x ${D} mm`,
      flipper: r['Flipper Length (mm)'] == null ? 'n/a' : `${r['Flipper Length (mm)']} mm`,
      mass: r['Body Mass (g)'] == null ? 'n/a' : `${(r['Body Mass (g)'] / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} kg`,
      sex: r.Sex === 'MALE' ? 'M' : r.Sex === 'FEMALE' ? 'F' : null,
    });
  }
  const doc = {
    study: 'Palmer Station LTER, nesting observations 2007-2009',
    note: 'bill is "culmen length x culmen depth"; n/a = not measured',
    islands: Object.entries(islands).map(([island, sp]) => ({ island, colonies: Object.entries(sp).map(([s, birds]) => ({ species: latin[s], birds })) })),
  };
  write('penguins.json', JSON.stringify(doc, null, 1) + '\n');
}

// ---------------------------------------------------------------- 3. cars, one text record per line
{
  const rows = json('cars.json');
  const f = (v, d = 0) => (v == null ? '?' : Number(v).toFixed(d));
  const lines = rows.map((r) => `[${r.Year.slice(0, 4)}] ${r.Name} (${r.Origin}) -- mpg=${f(r.Miles_per_Gallon, r.Miles_per_Gallon % 1 ? 1 : 0)} cyl=${r.Cylinders} disp=${f(r.Displacement)} hp=${f(r.Horsepower)} lbs=${r.Weight_in_lbs} 0-60=${f(r.Acceleration, 1)}s`);
  write('cars.txt', lines.join('\n') + '\n');
}

// ---------------------------------------------------------------- 4. gapminder, keyed by country with per-measure year maps
{
  const rows = json('gapminder.json');
  const region = ['South Asia', 'Europe & Central Asia', 'Sub-Saharan Africa', 'Americas', 'East Asia & Pacific', 'Middle East & North Africa'];
  const human = (p) => (p >= 1e9 ? `${(p / 1e9).toFixed(2)}B` : p >= 1e6 ? `${(p / 1e6).toFixed(1)}M` : `${Math.round(p / 1e3)}K`);
  const doc = {};
  for (const r of rows) {
    const c = (doc[r.country] ??= { region: region[r.cluster], population: {}, life_expectancy: {}, babies_per_woman: {} });
    c.population[r.year] = human(r.pop);
    c.life_expectancy[r.year] = r.life_expect;
    c.babies_per_woman[r.year] = r.fertility;
  }
  write('gapminder.json', JSON.stringify(doc) + '\n');
}

// ---------------------------------------------------------------- 5. les misérables co-appearances, adjacency map
{
  const { nodes, links } = json('miserables.json');
  const doc = {};
  for (const n of nodes) doc[n.name] = { group: n.group, appears_with: {} };
  for (const l of links) {
    const a = nodes[l.source].name, b = nodes[l.target].name;
    doc[a].appears_with[b] = l.value;
    doc[b].appears_with[a] = l.value;
  }
  write('miserables.json', JSON.stringify(doc, null, 1) + '\n');
}

// ---------------------------------------------------------------- 6. flare: file listing + import graph in another naming scheme
{
  const nodes = json('flare.json');
  const deps = json('flare-dependencies.json');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const pathOf = (n) => (n.parent ? [...pathOf(byId.get(n.parent)), n.name] : [n.name]);
  const leaves = nodes.filter((n) => n.size !== undefined);
  write('flare_files.txt', leaves.map((n) => `${String(n.size).padStart(6)}  ${pathOf(n).join('/')}.as`).join('\n') + '\n');
  const imports = new Map();
  for (const d of deps) {
    // vega's dependency list points from the imported module (source) to the importer (target).
    const s = pathOf(byId.get(d.target)).join('.'), t = pathOf(byId.get(d.source)).join('.');
    if (!imports.has(s)) imports.set(s, []);
    imports.get(s).push(t);
  }
  write('flare_imports.jsonl', [...imports].map(([m, im]) => JSON.stringify({ module: m, imports: im })).join('\n') + '\n');
}

// ---------------------------------------------------------------- 7. seattle weather in US units, nested
{
  const lines = readV('seattle-weather.csv').trim().split('\n').slice(1).map((l) => l.split(','));
  const toF = (c) => Math.round((Number(c) * 9) / 5 * 10 + 320) / 10;
  write('seattle_weather.jsonl', lines.map(([d, p, hi, lo, w, sky]) => {
    const [y, m, dd] = d.split('-');
    return JSON.stringify({ day: `${m}/${dd}/${y}`, obs: { rain_in: Math.round((Number(p) / 25.4) * 100) / 100, hi_F: toF(hi), lo_F: toF(lo), wind_mph: Math.round(Number(w) * 2.237 * 10) / 10 }, sky });
  }).join('\n') + '\n');
}

// ---------------------------------------------------------------- 8. US population by age and sex (census), coded
{
  const rows = json('population.json');
  write('us_population.csv', csv(['year', 'age', 'sex', 'people'], rows.map((r) => [r.year, r.age, r.sex, r.people])));
}

// ================================================================ synthetic

// ---------------------------------------------------------------- 9. web access log
{
  const start = Date.UTC(2026, 2, 2); // Mon 2 Mar 2026
  const days = 28;
  const deploy = Date.UTC(2026, 2, 16, 14, 0);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const stamp = (t) => { const d = new Date(t); return `${pad(d.getUTCDate())}/${mon[d.getUTCMonth()]}/${d.getUTCFullYear()}:${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`; };
  const lognorm = (median, sigma) => median * Math.exp(sigma * normal());
  const terms = ['shoes', 'tent', 'jacket', 'headlamp', 'stove', 'boots', 'socks', 'rope', 'map', 'gloves'];
  const ips = Array.from({ length: 900 }, () => `${10 + Math.floor(rand() * 200)}.${Math.floor(rand() * 255)}.${Math.floor(rand() * 255)}.${1 + Math.floor(rand() * 254)}`);
  const agents = ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', 'Mozilla/5.0 (Linux; Android 15)', 'curl/8.9.1'];
  const lines = [];
  // hourly traffic shape (UTC), weekday vs weekend
  const wk = [2, 1, 1, 1, 1, 2, 4, 7, 10, 12, 13, 13, 12, 12, 13, 12, 11, 10, 10, 11, 11, 9, 6, 3];
  const we = [3, 2, 1, 1, 1, 1, 2, 3, 5, 7, 9, 10, 10, 10, 9, 9, 9, 10, 12, 14, 14, 11, 7, 4];
  for (let d = 0; d < days; d++) {
    const day = start + d * 864e5;
    const dow = new Date(day).getUTCDay();
    const weekend = dow === 0 || dow === 6;
    for (let h = 0; h < 24; h++) {
      const n = Math.round((weekend ? we : wk)[h] * 3.2 * (0.85 + rand() * 0.3));
      for (let i = 0; i < n; i++) {
        const t = day + h * 36e5 + Math.floor(rand() * 36e5);
        const ep = weighted([['/', 20], ['/search', 30], ['/product', 28], ['/cart', 10], ['/checkout', 5], ['/static', 25]]);
        let url, status = 200, rt, bytes;
        if (ep === '/') { url = '/'; rt = lognorm(0.045, 0.35); bytes = 18000 + Math.floor(rand() * 2000); }
        else if (ep === '/search') {
          url = `/search?q=${pick(terms)}${rand() < 0.3 ? `&page=${2 + Math.floor(rand() * 3)}` : ''}`;
          rt = t >= deploy && rand() < 0.35 ? lognorm(0.95, 0.25) : lognorm(0.085, 0.3);
          bytes = 30000 + Math.floor(rand() * 15000);
        } else if (ep === '/product') { url = `/product/${1000 + Math.floor(rand() * 400)}`; rt = lognorm(0.06, 0.35); bytes = 22000 + Math.floor(rand() * 9000); if (rand() < 0.03) { status = 404; bytes = 1200; } }
        else if (ep === '/cart') { url = '/cart'; rt = lognorm(0.07, 0.3); bytes = 9000 + Math.floor(rand() * 3000); }
        else if (ep === '/checkout') { url = '/checkout'; rt = lognorm(0.25, 0.4); bytes = 6000; if (rand() < 0.02) { status = 500; bytes = 800; } }
        else { url = `/static/${pick(['app.js', 'app.css', 'logo.svg', 'fonts/inter.woff2'])}`; rt = lognorm(0.004, 0.5); bytes = 4000 + Math.floor(rand() * 90000); if (rand() < 0.2) { status = 304; bytes = 0; } }
        const method = ep === '/checkout' || (ep === '/cart' && rand() < 0.3) ? 'POST' : 'GET';
        lines.push([t, `${pick(ips)} - - [${stamp(t)}] "${method} ${url} HTTP/1.1" ${status} ${bytes} "-" "${pick(agents)}" rt=${rt.toFixed(3)}`]);
      }
      // Nightly export job at 02:00; on Sundays it collides with the backup window and fails a lot.
      if (h === 2) {
        const n2 = 60 + Math.floor(rand() * 20);
        for (let i = 0; i < n2; i++) {
          const t = day + 2 * 36e5 + Math.floor(rand() * 36e5);
          const fail = dow === 0 ? rand() < 0.45 : rand() < 0.01;
          const rt = fail ? 30 + rand() * 0.5 : lognorm(1.8, 0.3);
          lines.push([t, `10.0.4.17 - - [${stamp(t)}] "GET /api/export?table=${pick(['orders', 'users', 'events'])}&part=${i} HTTP/1.1" ${fail ? 503 : 200} ${fail ? 0 : 200000 + Math.floor(rand() * 400000)} "-" "export-worker/2.3" rt=${rt.toFixed(3)}`]);
        }
      }
    }
  }
  lines.sort((a, b) => a[0] - b[0]);
  write('access.log', lines.map((l) => l[1]).join('\n') + '\n');
}

// ---------------------------------------------------------------- 10. stock trades (ticks)
{
  const syms = ['ORBT', 'KLDR', 'VNTA', 'PLXO'];
  const days = [];
  for (let t = Date.UTC(2026, 0, 5); days.length < 60; t += 864e5) { const dow = new Date(t).getUTCDay(); if (dow !== 0 && dow !== 6 && t !== Date.UTC(2026, 0, 19) && t !== Date.UTC(2026, 1, 16)) days.push(t); }
  const earnings = Date.UTC(2026, 1, 12);
  const px = { ORBT: 4210, KLDR: 8875, VNTA: 2390, PLXO: 6120 };
  const rows = [];
  for (const day of days) {
    const factor = normal() * 0.012; // shared by VNTA and PLXO
    const open = day + (14 * 60 + 30) * 6e4, close = day + 21 * 36e5;
    for (const s of syms) {
      let drift = 0, vol = 0.012, gap = 0;
      if (s === 'ORBT') { drift = 0.004; vol = 0.006; }
      if (s === 'VNTA') { drift = factor; vol = 0.004; }
      if (s === 'PLXO') { drift = factor * 2.1 - 0.001; vol = 0.006; }
      if (s === 'KLDR') {
        const dd = Math.round((day - earnings) / 864e5);
        if (day === earnings) gap = -0.18;
        else if (day > earnings && dd <= 28) drift = 0.009;
        else drift = 0.0005;
      }
      const n = 30 + Math.floor(rand() * 25);
      const times = Array.from({ length: n }, () => open + Math.floor(rand() * (close - open))).sort((a, b) => a - b);
      let p = px[s] * (1 + gap + normal() * vol * 0.3);
      times.forEach((t, i) => {
        const frac = i / n;
        let step = drift / n + (normal() * vol) / Math.sqrt(n);
        if (s === 'KLDR' && day === earnings) step += frac < 0.3 ? -0.002 : 0.0035; // sell-off then strong intraday recovery
        p *= 1 + step;
        rows.push([t, s, Math.round(p), 100 * (1 + Math.floor(rand() * 20))]);
      });
      px[s] = p;
    }
  }
  rows.sort((a, b) => a[0] - b[0]);
  write('trades.csv', csv(['ts', 'sym', 'px', 'qty'], rows));
}

// ---------------------------------------------------------------- 11. employee survey
{
  const statements = [
    'Q1: I understand how my work supports our goals',
    'Q2: My workload is manageable',
    'Q3: I get useful feedback on my work',
    'Q4: I would recommend this company as a place to work',
    'Q5: I have the tools I need to do my job well',
    'Q6: Decisions are communicated clearly',
    'Q7: My manager supports my growth',
    'Q8: I see myself working here in two years',
  ];
  const levels = ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree'];
  const depts = [['Engineering', 190], ['Support', 140], ['Sales', 120], ['Marketing', 70], ['Finance', 50]];
  const spell = { Engineering: ['Engineering', 'engineering', 'Eng', 'ENGINEERING '], Support: ['Support', 'Customer Support', 'support'], Sales: ['Sales', 'sales', 'Sales '], Marketing: ['Marketing', 'marketing', 'Mktg'], Finance: ['Finance', 'finance'] };
  // Distribution over the 5 levels for each statement, optionally by dept.
  const dist = (q, dept) => {
    switch (q) {
      case 0: return [2, 5, 13, 50, 30];
      case 1: return dept === 'Support' ? [48, 34, 8, 7, 3] : dept === 'Engineering' ? [6, 12, 12, 45, 25] : [3, 10, 15, 47, 25];
      case 2: return [7, 15, 50, 21, 7];
      case 3: return dept === 'Support' ? [12, 20, 25, 30, 13] : [3, 8, 20, 44, 25];
      case 4: return dept === 'Engineering' ? [30, 38, 14, 13, 5] : [2, 8, 18, 47, 25];
      case 5: return [10, 26, 30, 26, 8];
      case 6: return [3, 7, 15, 43, 32];
      case 7: return dept === 'Support' ? [22, 26, 24, 18, 10] : [5, 12, 28, 35, 20];
    }
  };
  const noise = (s) => pick([s, s, s, s.toLowerCase(), s.toUpperCase(), ` ${s}`, `${s} `]);
  const rows = [];
  let id = 1000;
  for (const [dept, n] of depts) for (let i = 0; i < n; i++) {
    const tenure = weighted([['<1y', 20], ['1-3y', 35], ['3-5y', 25], ['5y+', 20]]);
    rows.push([`R${id++}`, pick(spell[dept]), tenure, ...statements.map((_, q) => {
      if (rand() < 0.03) return pick(['', 'N/A', 'n/a']);
      return noise(weighted(levels.map((l, k) => [l, dist(q, dept)[k]])));
    })]);
  }
  write('survey.csv', csv(['respondent', 'department', 'tenure', ...statements], shuffle(rows)));
}

// ---------------------------------------------------------------- 12. clickstream sessions
{
  const events = [];
  const t0 = Date.UTC(2026, 2, 4);
  const next = (page) => {
    switch (page) {
      case '/home': return weighted([['/search', 45], ['/product', 25], ['/promo/spring', 5], [null, 25]]);
      case '/promo/spring': return weighted([['/product', 22], ['/home', 6], [null, 72]]);
      case '/search': return weighted([['/product', 60], ['/search', 18], [null, 22]]);
      case '/product': return weighted([['/cart', 34], ['/search', 22], ['/product', 14], [null, 30]]);
      case '/cart': return weighted([['/checkout', 45], ['/search', 22], [null, 33]]);
      case '/checkout': return weighted([['/thank-you', 56], ['/cart', 14], [null, 30]]);
      default: return null;
    }
  };
  for (let s = 0; s < 3000; s++) {
    const sid = `s${pad(s, 5)}`;
    let t = t0 + Math.floor(rand() * 7 * 864e5);
    let page = weighted([['/home', 38], ['/search', 22], ['/promo/spring', 25], ['/product', 15]]);
    for (let step = 0; page && step < 12; step++) {
      events.push({ session: sid, ts: new Date(t).toISOString(), page });
      t += 5000 + Math.floor(rand() * 90000);
      page = next(page);
    }
  }
  write('clickstream.jsonl', shuffle(events).map((e) => JSON.stringify(e)).join('\n') + '\n');
}

// ---------------------------------------------------------------- 13. multi-currency orders + fx rates
{
  const regions = { 'North America': ['USD', 30], EMEA: ['EUR', 28], APAC: ['JPY', 30], LATAM: ['BRL', 12] };
  const segMix = {
    'North America': [['Enterprise', 20], ['SMB', 45], ['Consumer', 30], ['Public sector', 5]],
    EMEA: [['Enterprise', 62], ['SMB', 18], ['Consumer', 12], ['Public sector', 8]],
    APAC: [['Enterprise', 12], ['SMB', 20], ['Consumer', 63], ['Public sector', 5]],
    LATAM: [['Enterprise', 15], ['SMB', 20], ['Consumer', 25], ['Public sector', 40]],
  };
  const size = { Enterprise: 6000, SMB: 2500, Consumer: 400, 'Public sector': 5000 };
  const regionCount = { 'North America': 1, EMEA: 1, APAC: 1, LATAM: 1 };
  const base = { USD: 1, EUR: 1.08, JPY: 0.0067, BRL: 0.18 };
  const fx = [];
  const rate = {};
  for (let m = 0; m < 12; m++) for (const c of Object.keys(base)) {
    const r = base[c] * (1 + 0.04 * Math.sin((m + c.length) / 2) + (c === 'BRL' ? -0.01 * m : 0));
    rate[`${m}|${c}`] = c === 'USD' ? 1 : r;
    if (c !== 'USD') fx.push([`2025-${pad(m + 1)}`, c, c === 'JPY' ? r.toFixed(6) : r.toFixed(4)]);
  }
  const money = (cur, v) => {
    if (cur === 'USD') return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (cur === 'EUR') return `€${v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (cur === 'JPY') return `¥${Math.round(v).toLocaleString('en-US')}`;
    return `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  const rows = [];
  let id = 50000;
  for (let i = 0; i < 4200; i++) {
    const region = weighted(Object.entries(regions).map(([r, [, w]]) => [r, w]));
    regionCount[region]++;
    const cur = regions[region][0];
    const seg = weighted(segMix[region]);
    // APAC ramps up through the year (a new reseller signed in spring); everyone else is flat.
    const m = region === 'APAC' ? Math.min(11, Math.floor(12 * Math.sqrt(rand()))) : Math.floor(rand() * 12);
    const d = 1 + Math.floor(rand() * 28);
    const usd = size[seg] * Math.exp(0.6 * normal()) * (region === 'North America' && seg === 'Enterprise' ? 1.4 : 1);
    const local = usd / rate[`${m}|${cur}`];
    rows.push([`SO-${id++}`, `2025-${pad(m + 1)}-${pad(d)}`, region, seg, money(cur, local)]);
  }
  write('orders.csv', csv(['order_id', 'placed', 'region', 'segment', 'amount'], shuffle(rows)));
  write('fx_rates.csv', csv(['month', 'currency', 'usd_per_unit'], fx));
}
