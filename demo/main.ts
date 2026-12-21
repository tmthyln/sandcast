import { Sandcast, formatResult, sandcastTool, type HandleInfo, type Lang, type RunRequest } from '../src/index.ts';
import { CHARTS, CHART_GROUPS, chartToolDefs, runChart } from './charts/index.ts';
import { DATASETS } from './datasets/index.ts';
import { Inspector } from './inspect.ts';
import { QUESTIONS, type Question } from './questions.ts';

// The playground follows an analysis from start to finish: ask a question, explore the raw
// data, transform it with sandcast, then visualize the result with a chart tool. Each step can
// hand its result to the next.

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const status = $('status');
const output = $<HTMLPreElement>('output');
const program = $<HTMLTextAreaElement>('program');

// Dataset files, bundled as text so the playground works offline.
const files = import.meta.glob('./datasets/data/*', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;

type View = 'ask' | 'explore' | 'transform' | 'visualize';
const VIEWS: View[] = ['ask', 'explore', 'transform', 'visualize'];

let lang: Lang = 'sql';
let inspector: Inspector | undefined;
let handles: HandleInfo[] = [];
let lastResult: string | undefined;
let currentQuestion: Question | undefined;
const drafts: Record<Lang, string> = {
  sql: "SELECT region, segment, count(*) AS orders, any_value(amount) AS example_amount\nFROM orders\nGROUP BY ALL\nORDER BY region, orders DESC",
  jq: 'to_entries | map({country: .key, region: .value.region, pop_2005: .value.population["2005"]}) | .[:10]',
  sh: "grep -o '\" [0-9][0-9][0-9] ' access_log | sort | uniq -c | sort -rn",
};

const EXAMPLES: (RunRequest & { label: string; warn?: boolean })[] = [
  { label: 'unpivot wide months', lang: 'sql', program: "SELECT Industry, month, cell\nFROM (UNPIVOT industry_unemployment ON COLUMNS(* EXCLUDE Industry) INTO NAME month VALUE cell)\nLIMIT 20" },
  { label: 'parse log lines', lang: 'sql', program: "SELECT regexp_extract(line, '\\[([^ \\]]+)', 1) AS time,\n  regexp_extract(line, '\"[A-Z]+ ([^ ?]+)', 1) AS path,\n  regexp_extract(line, ' rt=([\\d.]+)', 1)::DOUBLE AS rt_s\nFROM access_log LIMIT 20" },
  { label: 'jq: flatten penguins', lang: 'jq', input: 'penguins', program: '.islands[] | .island as $i | .colonies[] | .species as $s | .birds[:2][] | {island: $i, species: $s, bill, mass}' },
  { label: 'jq: adjacency to edges', lang: 'jq', input: 'miserables', program: 'to_entries[] | .key as $a | .value.appears_with | to_entries[] | select($a < .key) | {source: $a, target: .key, chapters: .value}' },
  { label: 'sh: slow searches', lang: 'sh', program: "grep 'GET /search' access_log | grep -E 'rt=[1-9]' | head -5" },
  { label: 'summarize', lang: 'sql', program: 'SUMMARIZE trades' },
  { label: 'blocked: file read', lang: 'sql', program: "SELECT * FROM read_text('/etc/passwd')", warn: true },
  { label: 'runaway: timeout', lang: 'jq', program: 'def loop: loop; loop', warn: true },
];

const sizeText = (h: HandleInfo) => `${h.size.toLocaleString()} ${h.kind === 'table' ? 'row' : h.kind === 'json' ? 'item' : 'line'}${h.size === 1 ? '' : 's'}`;
const isDataset = (name: string) => DATASETS.some((d) => d.handle === name);
const describeHandle = (h: HandleInfo) =>
  DATASETS.find((d) => d.handle === h.name)?.description ?? h.shape ?? h.columns?.map((c) => `${c.name} ${c.type}`).join(', ') ?? '';

function setBusy(text: string | undefined) {
  status.textContent = text ?? 'ready';
  status.classList.toggle('busy', !!text);
}

// ---- Views ---------------------------------------------------------------------------------

function setView(v: View, push = true) {
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.flow button')) b.setAttribute('aria-selected', String(b.dataset.target === v));
  for (const e of document.querySelectorAll<HTMLElement>('[data-view]')) e.hidden = e.dataset.view !== v;
  if (push && location.hash !== `#${v}`) history.replaceState(null, '', `#${v}`);
  $('qbar').hidden = v === 'ask' || !currentQuestion;
  if (v === 'explore') {
    // Arriving from a question: show the data it starts from.
    if (!inspector?.current && currentQuestion) openHandle(currentQuestion.datasets[0], false);
    else inspector?.render();
  }
  window.scrollTo({ top: 0 });
}

const viewFromHash = (): View => (VIEWS as string[]).includes(location.hash.slice(1)) ? location.hash.slice(1) as View : 'ask';

// ---- Data list -----------------------------------------------------------------------------

function markSelected(name?: string) {
  for (const li of document.querySelectorAll<HTMLElement>('ul.handles li')) li.setAttribute('aria-current', String(li.dataset.name === name));
  const h = handles.find((x) => x.name === name);
  $('ins-desc').textContent = h ? describeHandle(h) : '';
  $<HTMLButtonElement>('ins-transform').disabled = !h;
}

function openHandle(name: string, switchView = true) {
  const h = handles.find((x) => x.name === name);
  if (!h) return;
  inspector?.open(h);
  if (switchView) setView('explore');
}

async function refreshHandles(sp: Sandcast, fresh?: string) {
  handles = await sp.list();
  const item = (h: HandleInfo) => {
    const li = el('li', {}, el('span', { className: 'name', textContent: h.name }), el('span', { className: `kind ${h.kind}`, textContent: h.kind }), el('span', { className: 'meta', textContent: sizeText(h) }));
    li.dataset.name = h.name;
    li.title = describeHandle(h);
    li.tabIndex = 0;
    li.onclick = () => openHandle(h.name);
    li.onkeydown = (ev) => { if (ev.key === 'Enter') openHandle(h.name); };
    if (h.name === fresh) li.classList.add('fresh');
    return li;
  };
  const results = handles.filter((h) => !isDataset(h.name));
  $('handles').replaceChildren(...handles.filter((h) => isDataset(h.name)).map(item));
  $('results').replaceChildren(...results.map(item));
  $('results-head').hidden = results.length === 0;
  inspector?.sync(handles);
  markSelected(inspector?.current);
  const sel = $<HTMLSelectElement>('jq-input');
  const cur = sel.value;
  sel.replaceChildren(new Option('(none: -n)', ''), ...handles.map((h) => new Option(h.name, h.name)));
  if (!sel.dataset.ready) {
    sel.dataset.ready = '1';
    sel.value = 'gapminder';
  } else sel.value = handles.some((h) => h.name === cur) ? cur : '';
  updateChartHelp();
}

// ---- Transform -----------------------------------------------------------------------------

function setLang(l: Lang) {
  drafts[lang] = program.value;
  lang = l;
  program.value = drafts[l];
  for (const b of document.querySelectorAll<HTMLButtonElement>('#lang-tabs button')) b.setAttribute('aria-pressed', String(b.dataset.lang === l));
  $('input-wrap').hidden = l !== 'jq';
  $('flags-wrap').hidden = l !== 'jq';
}

/** Put a request in the editor (without running it). */
function loadRequest(req: RunRequest) {
  setLang(req.lang);
  program.value = req.program;
  $<HTMLSelectElement>('jq-input').value = req.lang === 'jq' ? req.input ?? '' : $<HTMLSelectElement>('jq-input').value;
  $<HTMLInputElement>('jq-flags').value = req.flags?.join(' ') ?? '';
  $<HTMLInputElement>('as').value = req.as ?? '';
}

/** A first program for looking at a handle, in the language that suits its kind. */
function starterFor(h: HandleInfo): RunRequest {
  if (h.kind === 'table') return { lang: 'sql', program: `SELECT *\nFROM ${h.name}\nLIMIT 20` };
  if (h.kind === 'text') return { lang: 'sql', program: `SELECT line\nFROM ${h.name}\nLIMIT 20` };
  return { lang: 'jq', input: h.name, program: 'if type == "array" then .[:3] else to_entries[:3] | from_entries end' };
}

function show(text: string, isError: boolean) {
  output.textContent = text;
  output.classList.toggle('err', isError);
}

// ---- Visualize -----------------------------------------------------------------------------

let chartName = CHARTS[0].name;
const chartInput = () => $<HTMLTextAreaElement>('chart-input');

/** The sandcast steps (from some question's reference solution) that create each handle. */
const makers = new Map<string, { q: Question; steps: RunRequest[] }>();
for (const q of QUESTIONS) {
  const done: RunRequest[] = [];
  for (const s of q.steps) {
    if (s.tool !== 'sandcast') continue;
    const req = s.input as RunRequest;
    done.push(req);
    if (req.as && !makers.has(req.as)) makers.set(req.as, { q, steps: [...done] });
  }
}

const chartData = (): string | undefined => {
  try {
    const d = JSON.parse(chartInput().value)?.data;
    return typeof d === 'string' ? d : undefined;
  } catch { return undefined; }
};

/** Under the chart input: the columns of the handle it draws, or how to create that handle. */
function updateChartHelp() {
  const name = chartData();
  const h = name ? handles.find((x) => x.name === name) : undefined;
  $('chart-cols').textContent = h?.columns ? `${h.name}: ${h.columns.map((c) => `${c.name} ${c.type}`).join(', ')}` : '';
  const need = $('chart-need');
  const maker = name && !h ? makers.get(name) : undefined;
  need.hidden = !maker;
  if (maker) {
    const btn = el('button', { className: 'btn ghost', textContent: `Create ${name}` });
    btn.onclick = () => createHandle(name!);
    need.replaceChildren(
      el('span', {}, 'This example draws ', el('code', { textContent: name! }), `, which doesn't exist yet. It comes from ${maker.steps.length} sandcast step${maker.steps.length > 1 ? 's' : ''} in the question “${maker.q.id}”.`),
      btn,
    );
  }
}

let sandcast: Sandcast;

async function createHandle(name: string) {
  const maker = makers.get(name);
  if (!maker) return;
  setBusy(`creating ${name}…`);
  for (const req of maker.steps) {
    const r = await sandcast.run(req);
    if (!r.ok) { show(formatResult(r), true); break; }
  }
  setBusy(undefined);
  await refreshHandles(sandcast, name);
}

function pickChart(name: string, input?: Record<string, unknown>) {
  chartName = name;
  const c = CHARTS.find((x) => x.name === name)!;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#chart-picker button')) b.setAttribute('aria-checked', String(b.dataset.name === name));
  $('chart-title').textContent = c.title;
  $('chart-desc').textContent = c.description;
  $<HTMLAnchorElement>('chart-gallery').href = c.gallery;
  const ex = input ?? chartExamples.get(c.name);
  chartInput().value = JSON.stringify(ex ?? Object.fromEntries(c.required.map((k) => [k, ''])), null, 2);
  updateChartHelp();
}

// Prefill each chart with the input a reference solution uses, if any.
const chartExamples = new Map<string, Record<string, unknown>>();
for (const q of QUESTIONS) for (const s of q.steps) if (s.tool !== 'sandcast' && !chartExamples.has(s.tool)) chartExamples.set(s.tool, s.input as Record<string, unknown>);

const fetchRows = (sp: Sandcast) => async (h: string) => (await sp.export(h, 'rows')) as Record<string, unknown>[];

/** Run a chart tool and put its SVG in `box`; returns the tool-result text. */
async function drawChart(sp: Sandcast, name: string, input: unknown, box: HTMLElement): Promise<{ ok: boolean; text: string }> {
  const r = await runChart(name, input, fetchRows(sp), document);
  box.innerHTML = r.ok ? r.svg : '';
  return r;
}

function setupCharts(sp: Sandcast) {
  $('chart-picker').replaceChildren(...CHART_GROUPS.map((g) => el('div', { className: 'group' },
    el('h3', { textContent: g.label }),
    el('div', {}, ...g.charts.map((c) => {
      const b = el('button', { textContent: c.title.replace(/ (chart|diagram|plot)$/i, ''), title: c.name, role: 'radio' } as Partial<HTMLButtonElement>);
      b.dataset.name = c.name;
      b.onclick = () => pickChart(c.name);
      return b;
    })),
  )));
  pickChart(chartName);
  let t: ReturnType<typeof setTimeout>;
  chartInput().addEventListener('input', () => { clearTimeout(t); t = setTimeout(updateChartHelp, 250); });
  const draw = async () => {
    const out = $('chart-output');
    let parsed: unknown;
    try { parsed = JSON.parse(chartInput().value); } catch (e) {
      out.textContent = `error: the input isn't valid JSON: ${(e as Error).message}`;
      out.classList.add('err');
      return;
    }
    out.textContent = 'drawing…';
    const r = await drawChart(sp, chartName, parsed, $('chart-svg'));
    out.textContent = r.text;
    out.classList.toggle('err', !r.ok);
  };
  $('chart-run').onclick = draw;
  chartInput().addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); draw(); } });
}

/** Send a handle to the chart editor, keeping the rest of the current input. */
function chartHandle(name: string) {
  let input: Record<string, unknown> = {};
  try { input = JSON.parse(chartInput().value); } catch { /* start over */ }
  // If the current question charts this handle, start from its reference chart.
  const step = currentQuestion?.steps.find((s) => s.tool !== 'sandcast' && (s.input as { data?: unknown }).data === name);
  if (step) pickChart(step.tool, step.input as Record<string, unknown>);
  else pickChart(chartName, { ...input, data: name });
  setView('visualize');
}

// ---- Ask -----------------------------------------------------------------------------------

function setupQuestions(sp: Sandcast) {
  let current: Question | undefined;
  const ul = $('qlist');
  const stepLis: HTMLLIElement[] = [];

  const select = (q: Question) => {
    current = currentQuestion = q;
    $('qbar-text').textContent = q.question;
    for (const li of ul.children) li.setAttribute('aria-current', String((li as HTMLElement).dataset.id === q.id));
    $('q-text').textContent = q.question;
    $('q-meta').replaceChildren(
      ...q.datasets.map((d) => { const c = el('button', { className: 'chip data', textContent: d, title: `Explore ${d}` }); c.onclick = () => openHandle(d); return c; }),
      ...q.charts.map((t) => { const c = el('button', { className: 'chip tool', textContent: t, title: `Open ${t}` }); c.onclick = () => { pickChart(t); setView('visualize'); }; return c; }),
    );
    $('q-why').textContent = q.why;
    $('q-answer').textContent = q.answer;
    $('q-status').textContent = '';
    stepLis.length = 0;
    $('q-steps').replaceChildren(...q.steps.map((s) => {
      const isRun = s.tool === 'sandcast';
      const req = s.input as RunRequest;
      const open = el('button', { className: 'btn ghost', textContent: isRun ? 'Open in Transform' : 'Open in Visualize' });
      open.onclick = () => {
        if (isRun) { loadRequest(req); setView('transform'); program.focus(); }
        else { pickChart(s.tool, s.input as Record<string, unknown>); setView('visualize'); }
      };
      const label = isRun ? `sandcast ${req.lang}${req.input ? ` over ${req.input}` : ''}, saved as ${req.as}` : s.tool;
      const li = el('li', { className: 'step' },
        el('div', { className: 'step-head' }, el('span', { className: 'label', textContent: label }), el('span', { className: 'phase', textContent: isRun ? 'transform' : 'visualize' }), el('span', { className: 'spacer' }), open),
        el('pre', { className: 'prog codebox', textContent: isRun ? req.program : JSON.stringify(s.input, null, 2) }),
        el('pre', { className: 'out' }),
      );
      stepLis.push(li);
      return li;
    }));
  };

  ul.replaceChildren(...QUESTIONS.map((q) => {
    const li = el('li', { tabIndex: 0 }, el('div', { className: 'qq', textContent: q.question }), el('div', { className: 'qd', textContent: `${q.datasets.join(', ')} → ${q.charts.map((c) => c.replace(/^chart_/, '')).join(', ')}` }));
    li.dataset.id = q.id;
    li.onclick = () => select(q);
    li.onkeydown = (ev) => { if (ev.key === 'Enter') select(q); };
    return li;
  }));
  select(QUESTIONS.find((q) => q.id === 'search-latency-regression') ?? QUESTIONS[0]);

  $('q-run').onclick = async () => {
    if (!current) return;
    const q = current;
    $('q-status').textContent = 'running…';
    for (const li of stepLis) { li.classList.remove('done', 'failed'); li.querySelector('.chart-box')?.remove(); li.querySelector('.out')!.textContent = ''; }
    for (const [i, s] of q.steps.entries()) {
      if (current !== q) return;
      const li = stepLis[i];
      const out = li.querySelector<HTMLElement>('.out')!;
      out.classList.remove('err');
      let ok: boolean;
      if (s.tool === 'sandcast') {
        const r = await sp.run(s.input as RunRequest);
        out.textContent = formatResult(r).split('\n').slice(0, 8).join('\n');
        ok = r.ok;
      } else {
        const box = el('div', { className: 'chart-box' });
        li.append(box);
        const r = await drawChart(sp, s.tool, s.input, box);
        out.textContent = r.text;
        ok = r.ok;
      }
      li.classList.add(ok ? 'done' : 'failed');
      if (!ok) { out.classList.add('err'); break; }
    }
    $('q-status').textContent = 'Done. The new handles are listed under Results.';
    await refreshHandles(sp);
  };
}

// ---- Start ---------------------------------------------------------------------------------

async function main() {
  $('tooldef').textContent = JSON.stringify([sandcastTool, ...chartToolDefs], null, 2);
  program.value = drafts.sql;
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.flow button')) b.onclick = () => setView(b.dataset.target as View);
  window.addEventListener('hashchange', () => setView(viewFromHash(), false));
  setView(viewFromHash(), false);

  const t0 = performance.now();
  const sp = sandcast = await Sandcast.create({ timeoutMs: 5000 });
  for (const d of DATASETS) {
    const text = await files[`./datasets/data/${d.file}`]();
    const r = await sp.load(d.handle, d.format === 'json' ? JSON.parse(text) : text, { format: d.format });
    if (!r.ok) throw new Error(`loading ${d.handle}: ${r.error}`);
  }
  inspector = new Inspector(sp, markSelected);
  status.textContent = `ready in ${Math.round(performance.now() - t0)} ms`;
  setupCharts(sp);
  setupQuestions(sp);
  await refreshHandles(sp);
  if (viewFromHash() === 'explore' && !inspector.current) openHandle(currentQuestion?.datasets[0] ?? 'access_log', false);
  $('qbar-steps').onclick = () => setView('ask');

  const run = async () => {
    const flags = $<HTMLInputElement>('jq-flags').value.trim();
    const input = $<HTMLSelectElement>('jq-input').value;
    const as = $<HTMLInputElement>('as').value.trim();
    const req: RunRequest = {
      lang, program: program.value,
      ...(lang === 'jq' && input ? { input } : {}),
      ...(lang === 'jq' && flags ? { flags: flags.split(/\s+/) } : {}),
      ...(as ? { as } : {}),
    };
    show('running…', false);
    setBusy('running…');
    const before = sp.restarts;
    const r = await sp.run(req);
    show(formatResult(r), !r.ok);
    setBusy(sp.restarts > before ? `worker restarted (${sp.restarts})` : undefined);
    lastResult = r.ok ? r.handle.name : undefined;
    $('to-chart').hidden = $('to-explore').hidden = !lastResult;
    if (lastResult) $('to-chart').textContent = `Chart ${lastResult}`;
    await refreshHandles(sp, lastResult);
  };

  $('run').onclick = run;
  program.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); run(); }
  });
  $('to-chart').onclick = () => lastResult && chartHandle(lastResult);
  $('to-explore').onclick = () => lastResult && openHandle(lastResult);
  $('ins-transform').onclick = () => {
    const h = handles.find((x) => x.name === inspector?.current);
    if (!h) return;
    loadRequest(starterFor(h));
    setView('transform');
    program.focus();
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#lang-tabs button')) b.onclick = () => setLang(b.dataset.lang as Lang);
  $('examples').replaceChildren(...EXAMPLES.map((ex) => {
    const b = el('button', { textContent: ex.label, className: ex.warn ? 'warn' : '' });
    if (ex.warn) b.title = 'Shows how sandcast refuses or stops this';
    b.onclick = () => { loadRequest(ex); run(); };
    return b;
  }));
  $('load-btn').onclick = async () => {
    const name = $<HTMLInputElement>('load-name').value.trim();
    const r = await sp.load(name, $<HTMLTextAreaElement>('load-data').value, { format: $<HTMLSelectElement>('load-format').value as any });
    $('load-msg').textContent = r.ok ? `Loaded ${r.handle.name}: ${sizeText(r.handle)}.` : `error: ${r.error}`;
    $('load-msg').classList.toggle('err', !r.ok);
    await refreshHandles(sp, r.ok ? r.handle.name : undefined);
    if (r.ok) openHandle(r.handle.name);
  };
  Object.assign(window, { sp });
}

main().catch((e) => {
  status.textContent = 'failed to start';
  show(String(e?.stack ?? e), true);
  setView('transform');
});
