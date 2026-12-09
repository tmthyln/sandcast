// Rough performance check (not a benchmark): the engine should handle ~100k rows comfortably.
import { beforeAll, expect, it } from 'vitest';
import { createNodeEngine } from '../src/node.ts';
import type { Engine } from '../src/engine.ts';

const N = 100_000;
let e: Engine;
const timings: Record<string, number> = {};

function timed<T>(label: string, fn: () => T): T {
  const t0 = performance.now();
  const r = fn();
  timings[label] = Math.round(performance.now() - t0);
  return r;
}

beforeAll(async () => {
  e = await createNodeEngine();
  const regions = ['north', 'south', 'east', 'west'];
  let csv = 'id,region,amount,note\n';
  for (let i = 0; i < N; i++) csv += `${i},${regions[i % 4]},${(i * 7919) % 1000}.${i % 100},item ${i % 977}\n`;
  const json = Array.from({ length: N }, (_, i) => ({ id: i, region: regions[i % 4], tags: i % 3 ? ['a'] : [], m: { x: i % 10 } }));
  timed('load csv (100k rows, 3.4 MB)', () => expect(e.load('big', csv).ok).toBe(true));
  timed('load json (100k objects)', () => expect(e.load('bigj', json).ok).toBe(true));
});

it('handles 100k rows across sql, jq and sh', () => {
  timed('sql group by', () => expect(e.run({ lang: 'sql', program: 'SELECT region, avg(amount) FROM big GROUP BY ALL' }).ok).toBe(true));
  timed('sql on json (first use materialises)', () => expect(e.run({ lang: 'sql', program: 'SELECT m.x, count(*) FROM bigj GROUP BY ALL' }).ok).toBe(true));
  timed('jq select over 100k', () => expect(e.run({ lang: 'jq', input: 'bigj', program: '[.[] | select(.m.x == 3)] | length' }).ok).toBe(true));
  timed('sh grep | cut | sort | uniq -c', () =>
    expect(e.run({ lang: 'sh', program: "grep -E 'item 9[0-9]$' big | cut -d, -f2 | sort | uniq -c" }).ok).toBe(true));
  timed('sh sort -t, -k3 -n', () => expect(e.run({ lang: 'sh', program: 'sort -t, -k3,3n big | head -3' }).ok).toBe(true));
  console.table(timings);
  for (const ms of Object.values(timings)) expect(ms).toBeLessThan(10_000);
});
