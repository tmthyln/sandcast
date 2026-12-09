// Smoke test for the built package: loads dist/node.js (or the installed `sandcast/node` when run
// with SANDCAST_IMPORT=sandcast/node) and exercises all three languages plus the lockdown.
import assert from 'node:assert/strict';

const spec = process.env.SANDCAST_IMPORT ?? new URL('../dist/node.js', import.meta.url).href;
const { createNodeEngine, sandcastTool } = await import(spec);

const e = await createNodeEngine();
const must = (r) => { if (!r.ok) throw new Error(`${r.error}${r.hint ? ` (${r.hint})` : ''}`); return r; };

must(e.load('orders', 'id,user,amount\n1,alice,10.5\n2,bob,3\n3,alice,7\n'));
must(e.load('users', [{ id: 'alice', plan: 'pro' }, { id: 'bob', plan: 'free' }]));

const sql = must(e.run({ lang: 'sql', program: 'SELECT "user", sum(amount) AS total FROM orders GROUP BY ALL ORDER BY total DESC', as: 'totals' }));
assert.deepEqual(e.export(sql.handle.name, 'rows'), [{ user: 'alice', total: 17.5 }, { user: 'bob', total: 3 }]);

const jq = must(e.run({ lang: 'jq', program: '[.[] | select(.plan == "pro") | .id]', input: 'users' }));
assert.deepEqual(e.export(jq.handle.name, 'json'), ['alice']);

const sh = must(e.run({ lang: 'sh', program: 'cat orders | grep alice | wc -l' }));
assert.equal(String(e.export(sh.handle.name, 'text')).trim(), '2');

const blocked = e.run({ lang: 'sql', program: "SELECT * FROM read_csv('https://example.com/x.csv')" });
assert.equal(blocked.ok, false, 'external access must be blocked');

assert.equal(sandcastTool.name.length > 0, true);
console.log(`dist smoke test passed (${spec})`);
