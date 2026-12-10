import { Sandcast, formatResult, sandcastTool, type Lang, type RunRequest } from '../src/index.ts';
import { CHARTS, chartToolDefs, runChart } from './charts/index.ts';
import { DATASETS } from './datasets/index.ts';
import { Inspector } from './inspect.ts';
import { QUESTIONS, type Question } from './questions.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const output = $<HTMLPreElement>('output');
const program = $<HTMLTextAreaElement>('program');

// Dataset files, bundled as text so the playground works offline.
const files = import.meta.glob('./datasets/data/*', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;

let lang: Lang = 'sql';
let inspector: Inspector | undefined;
const drafts: Record<Lang, string> = {
  sql: "SELECT region, segment, count(*) AS orders, any_value(amount) AS example_amount\nFROM orders\nGROUP BY ALL\nORDER BY region, orders DESC",
  jq: 'to_entries | map({country: .key, region: .value.region, pop_2005: .value.population["2005"]}) | .[:10]',
  sh: "grep -o '\" [0-9][0-9][0-9] ' access_log | sort | uniq -c | sort -rn",
};

const EXAMPLES: (RunRequest & { label: string })[] = [
  { label: 'unpivot wide months', lang: 'sql', program: "SELECT Industry, month, cell\nFROM (UNPIVOT industry_unemployment ON COLUMNS(* EXCLUDE Industry) INTO NAME month VALUE cell)\nLIMIT 20" },
  { label: 'parse log lines', lang: 'sql', program: "SELECT regexp_extract(line, '\\[([^ \\]]+)', 1) AS time,\n  regexp_extract(line, '\"[A-Z]+ ([^ ?]+)', 1) AS path,\n  regexp_extract(line, 'rt=([\\d.]+)', 1)::DOUBLE AS rt_s\nFROM access_log LIMIT 20" },
  { label: 'jq: flatten penguins', lang: 'jq', input: 'penguins', program: '.islands[] | .island as $i | .colonies[] | .species as $s | .birds[:2][] | {island: $i, species: $s, bill, mass}' },
  { label: 'jq: adjacency → edges', lang: 'jq', input: 'miserables', program: 'to_entries[] | .key as $a | .value.appears_with | to_entries[] | select($a < .key) | {source: $a, target: .key, chapters: .value}' },
  { label: 'sh: slow searches', lang: 'sh', program: "grep 'GET /search' access_log | grep -E 'rt=[1-9]' | head -5" },
  { label: 'describe', lang: 'sql', program: 'SUMMARIZE trades' },
  { label: 'blocked: file read', lang: 'sql', program: "SELECT * FROM read_text('/etc/passwd')" },
  { label: 'runaway (timeout)', lang: 'jq', program: 'def loop: loop; loop' },
];

function setLang(l: Lang) {
  drafts[lang] = program.value;
  lang = l;
  program.value = drafts[l];
  for (const b of document.querySelectorAll<HTMLButtonElement>('#lang-tabs button')) {
    b.setAttribute('aria-pressed', String(b.dataset.lang === l));
  }
  $('input-wrap').hidden = l !== 'jq';
  $('flags-wrap').hidden = l !== 'jq';
}

function show(text: string, isError: boolean) {
  output.textContent = text;
  output.classList.toggle('err', isError);
}

function setView(v: string) {
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.views button')) b.setAttribute('aria-selected', String(b.dataset.target === v));
  for (const el of document.querySelectorAll<HTMLElement>('[data-view]')) el.hidden = el.dataset.view !== v;
  if (v === 'data') inspector?.render();
}

function markSelected(name?: string) {
  for (const li of $('handles').children) li.setAttribute('aria-current', String((li as HTMLElement).dataset.name === name));
}

async function refreshHandles(sp: Sandcast) {
  const list = await sp.list();
  const ul = $('handles');
  ul.replaceChildren(...list.map((h) => {
    const li = document.createElement('li');
    const size = h.kind === 'table' ? `${h.size} rows` : h.kind === 'json' ? `${h.size} items` : `${h.size} lines`;
    li.innerHTML = `<span class="name"></span><span class="kind">${h.kind}</span><span class="meta">${size}</span>`;
    li.querySelector('.name')!.textContent = h.name;
    li.dataset.name = h.name;
    li.title = DATASETS.find((d) => d.handle === h.name)?.description ?? h.shape ?? h.columns?.map((c) => `${c.name} ${c.type}`).join(', ') ?? '';
    li.onclick = () => { setView('data'); inspector?.open(h); };
    return li;
  }));
  inspector?.sync(list);
  markSelected(inspector?.current);
  const sel = $<HTMLSelectElement>('jq-input');
  const cur = sel.value;
  sel.replaceChildren(new Option('(none: -n)', ''), ...list.map((h) => new Option(h.name, h.name)));
  if (!sel.dataset.ready) {
    sel.dataset.ready = '1';
    sel.value = 'gapminder';
  } else sel.value = list.some((h) => h.name === cur) ? cur : '';
}

const fetchRows = (sp: Sandcast) => async (h: string) => (await sp.export(h, 'rows')) as Record<string, unknown>[];

/** Run a chart tool and put its SVG in `box`; returns the tool-result text. */
async function drawChart(sp: Sandcast, name: string, input: unknown, box: HTMLElement): Promise<{ ok: boolean; text: string }> {
  const r = await runChart(name, input, fetchRows(sp), document);
  box.innerHTML = r.ok ? r.svg : '';
  return r;
}

function setupCharts(sp: Sandcast) {
  const sel = $<HTMLSelectElement>('chart-tool');
  const input = $<HTMLTextAreaElement>('chart-input');
  // Prefill each chart with the input a reference solution uses, if any.
  const example = new Map<string, Record<string, unknown>>();
  for (const q of QUESTIONS) for (const s of q.steps) if (s.tool !== 'sandcast' && !example.has(s.tool)) example.set(s.tool, s.input as Record<string, unknown>);
  sel.replaceChildren(...CHARTS.map((c) => new Option(`${c.title} (${c.name})`, c.name)));
  const pick = () => {
    const c = CHARTS.find((x) => x.name === sel.value)!;
    $('chart-desc').textContent = c.description;
    $<HTMLAnchorElement>('chart-gallery').href = c.gallery;
    const ex = example.get(c.name);
    input.value = JSON.stringify(ex ?? Object.fromEntries(c.required.map((k) => [k, ''])), null, 2);
  };
  sel.onchange = pick;
  pick();
  const draw = async () => {
    let parsed: unknown;
    try { parsed = JSON.parse(input.value); } catch (e) { $('chart-output').textContent = `error: invalid JSON: ${(e as Error).message}`; return; }
    $('chart-output').textContent = 'drawing…';
    const r = await drawChart(sp, sel.value, parsed, $('chart-svg'));
    $('chart-output').textContent = r.text;
    $('chart-output').classList.toggle('err', !r.ok);
  };
  $('chart-run').onclick = draw;
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); draw(); } });
}

function setupQuestions(sp: Sandcast) {
  let current: Question | undefined;
  const ul = $('qlist');
  const select = (q: Question) => {
    current = q;
    for (const li of ul.children) li.setAttribute('aria-current', String((li as HTMLElement).dataset.id === q.id));
    $('qdetail').hidden = false;
    $('q-text').textContent = q.question;
    $('q-meta').replaceChildren(...[...q.datasets.map((d) => `data: ${d}`), ...q.charts].map((t) => Object.assign(document.createElement('span'), { className: 'chip', textContent: t })));
    $('q-why').textContent = q.why;
    $('q-answer').textContent = q.answer;
    $('q-steps').replaceChildren();
    $('q-status').textContent = '';
    $('qdetail').scrollIntoView({ block: 'start' });
  };
  ul.replaceChildren(...QUESTIONS.map((q) => {
    const li = document.createElement('li');
    li.dataset.id = q.id;
    li.innerHTML = '<div class="qid"></div><div></div><div class="qcharts"></div>';
    li.children[0].textContent = q.id;
    li.children[1].textContent = q.question;
    li.children[2].textContent = `${q.datasets.join(', ')} → ${q.charts.join(', ')}`;
    li.onclick = () => select(q);
    return li;
  }));
  $('q-run').onclick = async () => {
    if (!current) return;
    const q = current;
    const steps = $('q-steps');
    steps.replaceChildren();
    $('q-status').textContent = 'running…';
    for (const [i, s] of q.steps.entries()) {
      const div = document.createElement('div');
      div.className = 'step';
      const label = Object.assign(document.createElement('div'), { className: 'label', textContent: `${i + 1}. ${s.tool === 'sandcast' ? `sandcast ${(s.input as RunRequest).lang}${(s.input as RunRequest).input ? ` (input ${(s.input as RunRequest).input})` : ''} → ${(s.input as RunRequest).as}` : s.tool}` });
      const prog = Object.assign(document.createElement('pre'), { className: 'prog', textContent: s.tool === 'sandcast' ? (s.input as RunRequest).program : JSON.stringify(s.input, null, 2) });
      const out = document.createElement('pre');
      div.append(label, prog, out);
      steps.append(div);
      if (s.tool === 'sandcast') {
        const r = await sp.run(s.input as RunRequest);
        out.textContent = formatResult(r).split('\n').slice(0, 8).join('\n');
        if (!r.ok) { out.classList.add('err'); break; }
      } else {
        const box = Object.assign(document.createElement('div'), { className: 'chart-box' });
        div.append(box);
        const r = await drawChart(sp, s.tool, s.input, box);
        out.textContent = r.text;
        if (!r.ok) { out.classList.add('err'); break; }
      }
    }
    $('q-status').textContent = 'done';
    await refreshHandles(sp);
  };
}

async function main() {
  $('tooldef').textContent = JSON.stringify([sandcastTool, ...chartToolDefs], null, 2);
  program.value = drafts.sql;
  for (const b of document.querySelectorAll<HTMLButtonElement>('nav.views button')) b.onclick = () => setView(b.dataset.target!);
  const t0 = performance.now();
  const sp = await Sandcast.create({ timeoutMs: 5000 });
  for (const d of DATASETS) {
    const text = await files[`./datasets/data/${d.file}`]();
    const r = await sp.load(d.handle, d.format === 'json' ? JSON.parse(text) : text, { format: d.format });
    if (!r.ok) throw new Error(`loading ${d.handle}: ${r.error}`);
  }
  inspector = new Inspector(sp, markSelected);
  status.textContent = `ready in ${Math.round(performance.now() - t0)} ms`;
  await refreshHandles(sp);
  setupCharts(sp);
  setupQuestions(sp);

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
    status.textContent = 'running…';
    const before = sp.restarts;
    const r = await sp.run(req);
    show(formatResult(r), !r.ok);
    status.textContent = sp.restarts > before ? `worker restarted (${sp.restarts})` : 'ready';
    await refreshHandles(sp);
  };

  $('run').onclick = run;
  program.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); run(); }
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('#lang-tabs button')) b.onclick = () => setLang(b.dataset.lang as Lang);
  $('examples').replaceChildren(...EXAMPLES.map((ex) => {
    const b = document.createElement('button');
    b.textContent = ex.label;
    b.onclick = () => {
      setLang(ex.lang);
      program.value = ex.program;
      if (ex.input) $<HTMLSelectElement>('jq-input').value = ex.input;
      else if (ex.lang === 'jq') $<HTMLSelectElement>('jq-input').value = '';
      run();
    };
    return b;
  }));
  $('load-btn').onclick = async () => {
    const name = $<HTMLInputElement>('load-name').value.trim();
    const r = await sp.load(name, $<HTMLTextAreaElement>('load-data').value, { format: $<HTMLSelectElement>('load-format').value as any });
    show(formatResult(r), !r.ok);
    await refreshHandles(sp);
  };
  Object.assign(window, { sp });
}

main().catch((e) => {
  status.textContent = 'failed to start';
  show(String(e?.stack ?? e), true);
});
