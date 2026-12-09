import { beforeAll, describe, expect, it } from 'vitest';
import { createNodeEngine } from '../src/node.ts';
import type { Engine } from '../src/engine.ts';
import type { RunOk, RunRequest, RunResult } from '../src/types.ts';
import { formatResult } from '../src/tool.ts';
import { EVENTS_JSONL, LOG_TEXT, ORDERS_CSV, USERS } from './fixtures.ts';

let e: Engine;

beforeAll(async () => {
  e = await createNodeEngine();
  expect(e.load('orders', ORDERS_CSV).ok).toBe(true);
  expect(e.load('users', USERS).ok).toBe(true);
  expect(e.load('events', EVENTS_JSONL).ok).toBe(true);
  expect(e.load('log', LOG_TEXT).ok).toBe(true);
});

function ok(req: RunRequest): RunOk {
  const r = e.run(req);
  if (!r.ok) throw new Error(`expected ok, got: ${formatResult(r)}`);
  return r;
}
function err(req: RunRequest): Extract<RunResult, { ok: false }> {
  const r = e.run(req);
  if (r.ok) throw new Error(`expected error, got: ${formatResult(r)}`);
  return r;
}
const sh = (program: string) => e.export(ok({ lang: 'sh', program }).handle.name, 'text') as string;

describe('loading', () => {
  it('detects formats', () => {
    const kinds = Object.fromEntries(e.list().map((h) => [h.name, h.kind]));
    expect(kinds).toMatchObject({ orders: 'table', users: 'json', events: 'json', log: 'text' });
  });
  it('sniffs CSV column types', () => {
    const cols = e.list().find((h) => h.name === 'orders')!.columns!;
    expect(cols.map((c) => c.type)).toEqual(['BIGINT', 'VARCHAR', 'VARCHAR', 'DOUBLE', 'DATE']);
  });
  it('summarises JSON shape', () => {
    const u = e.list().find((h) => h.name === 'users')!;
    expect(u.shape).toBe('array[4] of {id: string, name: string, tags: array of string, address: {city: string, zip: string}}');
    const ev = e.list().find((h) => h.name === 'events')!;
    expect(ev.shape).toContain('stream of 4 values');
    expect(ev.shape).toContain('amount?: number');
  });
  it('rejects bad names', () => {
    expect(e.load('my data', 'x').ok).toBe(false);
  });
});

describe('sql', () => {
  it('queries CSV tables', () => {
    const r = ok({ lang: 'sql', program: 'SELECT region, sum(amount) AS total FROM orders GROUP BY ALL ORDER BY total DESC', as: 'by_region' });
    expect(r.handle).toMatchObject({ name: 'by_region', kind: 'table', size: 4 });
    expect(e.export('by_region')).toEqual([
      { region: 'west', total: 546.5 },
      { region: 'east', total: 285 },
      { region: 'north', total: 99.99 },
      { region: 'south, coastal', total: 64.1 },
    ]);
    expect(r.preview).toContain('| region | total |');
  });
  it('materialises JSON handles with nested structs and lists', () => {
    ok({ lang: 'sql', program: "SELECT id, address.city AS city, len(tags) AS ntags FROM users WHERE list_contains(tags, 'vip') ORDER BY id", as: 'vips' });
    expect(e.export('vips')).toEqual([
      { id: 'alice', city: 'Portland', ntags: 2 },
      { id: 'carol', city: 'Seattle', ntags: 1 },
    ]);
  });
  it('joins across formats and chains results', () => {
    ok({ lang: 'sql', program: 'SELECT o.customer, u.name, o.amount FROM orders o JOIN users u ON u.id = o.customer', as: 'joined' });
    const r = ok({ lang: 'sql', program: 'SELECT name, count(*) n FROM joined GROUP BY name ORDER BY n DESC, name LIMIT 2' });
    expect(e.export(r.handle.name)).toEqual([{ name: 'Alice Ng', n: 2 }, { name: 'Bob Ortiz', n: 2 }]);
  });
  it('can query a text handle as CSV, and overwrite a handle from itself', () => {
    ok({ lang: 'sh', program: 'echo "a,b"; echo "1,2"; echo "3,4"', as: 'tiny' });
    ok({ lang: 'sql', program: 'SELECT a + b AS s FROM tiny', as: 'tiny' });
    expect(e.export('tiny')).toEqual([{ s: 3 }, { s: 7 }]);
  });
  it('gives agent-friendly errors', () => {
    expect(err({ lang: 'sql', program: 'SELECT amout FROM orders' }).error).toMatch(/Candidate bindings: .*"amount"/s);
    const missing = err({ lang: 'sql', program: 'SELECT * FROM ordrs' });
    expect(missing.hint).toMatch(/Did you mean orders\?/);
  });
  it('supports read-only inspection statements', () => {
    const rows = (program: string) => e.export(ok({ lang: 'sql', program }).handle.name, 'rows') as Record<string, unknown>[];
    expect(rows('DESCRIBE orders').map((r) => r.column_type)).toEqual(['BIGINT', 'VARCHAR', 'VARCHAR', 'DOUBLE', 'DATE']);
    expect(rows('SHOW orders')).toHaveLength(5);
    const stats = rows('SUMMARIZE orders');
    expect(stats).toHaveLength(5);
    expect(Object.keys(stats[0])).toEqual(expect.arrayContaining(['min', 'max', 'null_percentage']));
    // of a query, of a lazily materialised JSON handle, with a trailing comment or semicolon
    expect(rows('SUMMARIZE SELECT amount FROM orders WHERE amount > 0')).toHaveLength(1);
    expect(rows('DESCRIBE events').length).toBeGreaterThan(0);
    expect(rows('DESCRIBE orders -- columns')).toHaveLength(5);
    expect(rows('describe orders;')).toHaveLength(5);
    // and inside a shell pipeline
    expect(sh('cat orders | sql "SUMMARIZE stdin" | wc -l').trim()).not.toBe('0');
  });
});

describe('sql sandbox', () => {
  it.each([
    ["SELECT * FROM read_csv('https://example.com/x.csv')", /disabled/],
    ["SELECT * FROM read_text('/etc/passwd')", /disabled/],
    ["SELECT * FROM '/etc/passwd'", /disabled|does not exist/],
  ])('blocks file and network access: %s', (program, re) => {
    expect(err({ lang: 'sql', program }).error).toMatch(re);
  });
  it.each([
    'DROP TABLE orders',
    "COPY orders TO '/sp/x.csv'",
    "ATTACH '/tmp/x.db'",
    'INSTALL httpfs',
    'LOAD httpfs',
    'SET enable_external_access=true',
    "PRAGMA version",
    'CREATE TABLE t AS SELECT 1',
    'EXPLAIN SELECT * FROM orders',
  ])('allows only queries: %s', (program) => {
    expect(err({ lang: 'sql', program }).error).toMatch(/only queries are allowed/);
  });
  it.each(['SHOW TABLES', 'SHOW ALL TABLES', 'SHOW DATABASES', 'DESCRIBE', 'DESCRIBE;', 'SUMMARIZE'])(
    'points catalog listings at ls: %s',
    (program) => {
      const r = err({ lang: 'sql', program });
      expect(r.error).toMatch(/needs a handle or a query/);
      expect(r.hint).toMatch(/ls/);
    },
  );
  it('rejects statements smuggled into inspection statements', () => {
    const before = e.list().find((h) => h.name === 'orders')!.size;
    err({ lang: 'sql', program: 'DESCRIBE INSERT INTO orders VALUES (99)' });
    err({ lang: 'sql', program: "SUMMARIZE COPY orders TO '/sp/x.csv'" });
    expect(err({ lang: 'sql', program: 'DESCRIBE orders; DROP TABLE orders' }).error).toMatch(/one SQL statement/);
    expect(err({ lang: 'sql', program: 'SHOW orders); DROP TABLE orders; --' }).error).toMatch(/one SQL statement/);
    expect(e.list().find((h) => h.name === 'orders')!.size).toBe(before);
  });
  it('rejects multiple statements, including after a query', () => {
    expect(err({ lang: 'sql', program: 'SELECT 1; DROP TABLE orders' }).error).toMatch(/one SQL statement/);
    expect(err({ lang: 'sql', program: "SELECT ';' AS a; SELECT 2" }).error).toMatch(/one SQL statement/);
    // a trailing semicolon, or one inside a string, is fine
    ok({ lang: 'sql', program: "SELECT ';' AS a;" });
    expect(e.list().some((h) => h.name === 'orders')).toBe(true);
  });
  it('uses RE2 for regexes (no catastrophic backtracking)', () => {
    const t0 = Date.now();
    ok({ lang: 'sql', program: `SELECT regexp_matches(repeat('a', 5000) || '!', '(a+)+$') AS m` });
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('jq', () => {
  it('runs filters over JSON handles', () => {
    const r = ok({ lang: 'jq', program: '[.[] | select(.tags | index("vip")) | .name]', input: 'users' });
    expect(e.export(r.handle.name, 'json')).toEqual(['Alice Ng', 'Carol Diaz']);
  });
  it('treats JSON lines as a stream and reads tables as arrays of rows', () => {
    const r = ok({ lang: 'jq', program: 'select(.type == "error") | .detail.code', input: 'events' });
    expect(e.export(r.handle.name, 'json')).toBe(500);
    const t = ok({ lang: 'jq', program: 'map(.amount) | add', input: 'orders' });
    expect(e.export(t.handle.name, 'json')).toBeCloseTo(995.59);
  });
  it('exposes other handles as $name', () => {
    const r = ok({ lang: 'jq', program: '[$orders[] | select(.customer == "alice") | .amount] | add', flags: [] });
    expect(e.export(r.handle.name, 'json')).toBeCloseTo(136.25);
  });
  it('supports raw output and --arg', () => {
    const r = ok({ lang: 'jq', program: '.[] | select(.id == $who) | .address.city', input: 'users', flags: ['-r', '--arg', 'who', 'bob'] });
    expect(r.handle.kind).toBe('text');
    expect(e.export(r.handle.name, 'text')).toBe('Boston\n');
  });
  it('reports jq errors and blocks file flags and modules', () => {
    expect(err({ lang: 'jq', program: '.[] | .foo +', input: 'users' }).error).toMatch(/syntax error|compile error/);
    expect(err({ lang: 'jq', program: '.', flags: ['--rawfile', 'f', '/etc/passwd'] }).error).toMatch(/not supported/);
    expect(err({ lang: 'jq', program: 'include "x"; .' }).error).toMatch(/modules/);
  });
});

describe('sh', () => {
  it('runs grep | cut | sort | uniq -c pipelines', () => {
    expect(sh(`grep ERROR log | cut -d' ' -f4- | sort | uniq -c`)).toBe('      2 db timeout path=/api/orders\n');
    expect(sh(`grep -c -E 'WARN|ERROR' log`)).toBe('3\n');
    expect(sh(`grep -o 'ms=[0-9]\\+' log | head -n 2`)).toBe('ms=1200\nms=40\n');
  });
  it('treats handles as files, accepting extensions', () => {
    expect(sh('head -3 orders.csv | tail -n +2 | cut -d, -f2')).toBe('alice\nbob\n');
    expect(sh('wc -l orders')).toBe('      8 orders\n');
    expect(sh('cat orders | wc -l')).toBe('8\n');
  });
  it('sorts numerically by key with a delimiter', () => {
    expect(sh('tail -n +2 orders | sort -t, -k4,4nr | head -2 | cut -d, -f1')).toBe('3\n6\n');
  });
  it('supports sed substitutions, addresses and -n', () => {
    expect(sh(`sed -n '2,3p' log | sed -E 's/^([0-9-]+) .*(WARN|ERROR).*/\\2 on \\1/'`)).toBe('WARN on 2024-03-01\nERROR on 2024-03-01\n');
    expect(sh(`sed '/INFO/d' log | wc -l`)).toBe('3\n');
    expect(sh(`echo hello world | sed 's/o/0/g'`)).toBe('hell0 w0rld\n');
  });
  it('pipes into jq and sql', () => {
    expect(sh(`jq -r '.[].address.city' users | sort | head -1`)).toBe('Boston\n');
    expect(sh(`cat events | jq -c 'select(.type=="login") | .user' | tr -d '"' | paste -sd,`)).toBe('alice,bob\n');
    expect(sh(`grep -v west orders | sql "select region, count(*) as n from stdin group by all order by n desc, region"`)).toBe('region,n\neast,2\nnorth,1\n"south, coastal",1\n');
    expect(sh(`sql "select customer, amount from orders order by amount desc limit 1"`)).toBe('customer,amount\ncarol,410.25\n');
  });
  it('saves handles with > and supports && / ||', () => {
    const r = ok({ lang: 'sh', program: 'grep ERROR log > errors && wc -l errors' });
    expect(r.notes).toEqual(['wrote errors (2 lines)']);
    expect(e.export(r.handle.name, 'text')).toBe('      2 errors\n');
    expect(sh('grep NOPE log || echo none')).toBe('none\n');
    expect(e.list().find((h) => h.name === 'errors')?.kind).toBe('text');
  });
  it('handles quoting: single, double, ANSI-C and escapes', () => {
    expect(sh(`echo 'a  b' "c \\"d\\"" e\\ f`)).toBe('a  b c "d" e f\n');
    expect(sh(`printf 'x\\ty\\n' | cut -d $'\\t' -f2`)).toBe('y\n');
    expect(sh(`echo 'cost $5' | grep -F '$5'`)).toBe('cost $5\n');
  });
  it('lists and describes handles', () => {
    expect(sh('ls')).toMatch(/^orders: table, 7 rows × 5 cols/m);
    expect(sh('describe orders')).toMatch(/column_name \| column_type/);
  });
  it('rejects anything that is not a built-in, with hints', () => {
    const awk = err({ lang: 'sh', program: `awk '{print $1}' log` });
    expect(awk.error).toMatch(/awk is not available/);
    expect(awk.hint).toMatch(/sql/);
    expect(err({ lang: 'sh', program: 'curl https://example.com' }).error).toMatch(/no network/);
    expect(err({ lang: 'sh', program: 'echo $(cat log)' }).error).toMatch(/command substitution/);
    expect(err({ lang: 'sh', program: 'echo $HOME' }).error).toMatch(/variable expansion/);
    expect(err({ lang: 'sh', program: 'cat log &' }).error).toMatch(/background/);
    expect(err({ lang: 'sh', program: 'gerp x log' }).hint).toMatch(/Did you mean grep\?/);
    expect(err({ lang: 'sh', program: 'cat ordrs' }).hint).toMatch(/Did you mean orders\?/);
  });
  it('rejects backreferences instead of misreading them, and is linear-time', () => {
    expect(err({ lang: 'sh', program: `grep -E '(a)\\1' log` }).error).toMatch(/backreferences/);
    ok({ lang: 'sh', program: `echo ${'a'.repeat(30)}! > aaa` });
    const t0 = Date.now();
    expect(sh(`grep -cE '(a+)+$' aaa || true`)).toBe('0\n');
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('tool formatting', () => {
  it('formats results and errors for the agent', () => {
    const text = formatResult(e.run({ lang: 'sql', program: 'SELECT id, customer FROM orders ORDER BY id LIMIT 2', as: 'two' }));
    expect(text).toMatch(/^ok: two: table, 2 rows × 2 cols \(id BIGINT, customer VARCHAR\) \[\d+ ms\]\n\| id \| customer \|/);
    expect(formatResult(e.run({ lang: 'sql', program: 'DELETE FROM orders' }))).toMatch(/^error: only queries.*\nhint: /s);
  });
  it('truncates large previews', () => {
    const r = ok({ lang: 'sh', program: 'seq 1 1000' });
    expect(r.truncated).toBe(true);
    expect(r.preview.split('\n').length).toBe(40);
    expect(r.handle.size).toBe(1000);
  });
});

describe('playground-driven fixes', () => {
  it('reads non-CSV text handles in sql as a table of lines', () => {
    const r = ok({ lang: 'sql', program: 'SELECT count(*) AS n, min(line) AS first FROM log' });
    const lines = (e.export('log', 'text') as string).split('\n').filter(Boolean);
    expect(e.export(r.handle.name, 'rows')).toEqual([{ n: lines.length, first: [...lines].sort()[0] }]);
  });
  it('still parses CSV-shaped text output as CSV', () => {
    ok({ lang: 'sh', program: 'head -3 orders > top', as: 'top_run' });
    expect(e.list().find((h) => h.name === 'top')!.kind).toBe('text');
    const r = ok({ lang: 'sql', program: 'SELECT * FROM top' });
    expect(r.handle.columns!.map((c) => c.name)).toEqual(['id', 'customer', 'region', 'amount', 'placed_on']);
  });
  it('summarises map-like objects by their value shape', () => {
    const keyed = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, { a: i, b: { [`${1990 + i}`]: 'x' } }]));
    e.load('keyed', keyed);
    expect(e.list().find((h) => h.name === 'keyed')!.shape).toBe('{20 keys like "k0", "k1", …: {a: number, b: {20 keys like "1990", "1991", …: string}}}');
  });
  it('truncates long column lists in summaries', () => {
    e.load('wide', Array.from({ length: 40 }, (_, i) => `c${i}`).join(',') + '\n' + Array.from({ length: 40 }, () => '1').join(',') + '\n', { format: 'csv' });
    expect(formatResult(ok({ lang: 'sql', program: 'FROM wide' })).split('\n')[0]).toMatch(/c15 BIGINT, …\+24 more\)/);
  });
});
