import { Sandpipe, formatResult, sandpipeTool, type Lang, type RunRequest } from '../src/index.ts';
import { EVENTS_JSONL, LOG_TEXT, ORDERS_CSV, USERS } from '../test/fixtures.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const output = $<HTMLPreElement>('output');
const program = $<HTMLTextAreaElement>('program');

let lang: Lang = 'sql';
const drafts: Record<Lang, string> = {
  sql: 'SELECT region, count(*) AS orders, round(sum(amount), 2) AS total\nFROM orders\nGROUP BY ALL\nORDER BY total DESC',
  jq: '[.[] | {id, city: .address.city, vip: (.tags | index("vip") != null)}]',
  sh: "grep ERROR log | cut -d' ' -f4- | sort | uniq -c | sort -rn",
};

const EXAMPLES: (RunRequest & { label: string })[] = [
  { label: 'join csv × json', lang: 'sql', program: 'SELECT u.name, u.address.city AS city, sum(o.amount) AS spent\nFROM orders o JOIN users u ON u.id = o.customer\nGROUP BY ALL ORDER BY spent DESC' },
  { label: 'monthly totals', lang: 'sql', program: "SELECT strftime(placed_on, '%Y-%m') AS month, sum(amount) AS total\nFROM orders GROUP BY ALL ORDER BY month" },
  { label: 'unnest tags', lang: 'sql', program: 'SELECT tag, count(*) AS n FROM (SELECT unnest(tags) AS tag FROM users) GROUP BY ALL ORDER BY n DESC' },
  { label: 'jq: errors', lang: 'jq', input: 'events', program: 'select(.type == "error") | {user, code: .detail.code}' },
  { label: 'jq: $orders', lang: 'jq', input: 'users', program: 'map(. as $u | {name, orders: [$orders[] | select(.customer == $u.id) | .id]})' },
  { label: 'sh: slow requests', lang: 'sh', program: "grep -o 'path=[^ ]* ms=[0-9]*' log | sed 's/path=//; s/ ms=/,/' | sort -t, -k2,2nr" },
  { label: 'sh: save + sql', lang: 'sh', program: 'grep -v north orders > not_north && sql --table "select region, count(*) n from not_north group by all"' },
  { label: 'blocked: file read', lang: 'sql', program: "SELECT * FROM read_text('/etc/passwd')" },
  { label: 'blocked: awk', lang: 'sh', program: "awk -F, '{s+=$4} END {print s}' orders" },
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

async function refreshHandles(sp: Sandpipe) {
  const list = await sp.list();
  const ul = $('handles');
  ul.replaceChildren(...list.map((h) => {
    const li = document.createElement('li');
    const size = h.kind === 'table' ? `${h.size} rows` : h.kind === 'json' ? `${h.size} items` : `${h.size} lines`;
    li.innerHTML = `<span class="name"></span><span class="kind">${h.kind}</span><span class="meta">${size}</span>`;
    li.querySelector('.name')!.textContent = h.name;
    li.title = h.shape ?? h.columns?.map((c) => `${c.name} ${c.type}`).join(', ') ?? '';
    li.onclick = async () => show(await sp.describe(h.name), false);
    return li;
  }));
  const sel = $<HTMLSelectElement>('jq-input');
  const cur = sel.value;
  sel.replaceChildren(new Option('(none: -n)', ''), ...list.map((h) => new Option(h.name, h.name)));
  if (!sel.dataset.ready) {
    sel.dataset.ready = '1';
    sel.value = 'users';
  } else sel.value = list.some((h) => h.name === cur) ? cur : '';
}

async function main() {
  $('tooldef').textContent = JSON.stringify(sandpipeTool, null, 2);
  program.value = drafts.sql;
  const t0 = performance.now();
  const sp = await Sandpipe.create({ timeoutMs: 3000 });
  await sp.load('orders', ORDERS_CSV);
  await sp.load('users', USERS);
  await sp.load('events', EVENTS_JSONL);
  await sp.load('log', LOG_TEXT);
  status.textContent = `ready in ${Math.round(performance.now() - t0)} ms`;
  await refreshHandles(sp);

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
