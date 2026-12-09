// Runs the reference solutions in questions.ts and writes each chart to an output directory.
//
//   node demo/run-questions.ts OUT_DIR [question-id ...]
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-ignore -- built output; run `npm run build` first.
import { formatResult } from '../dist/node.js';
import { QUESTIONS } from './questions.ts';
import { engineWithData, renderChart, svgToPng } from './harness.ts';

const [out, ...ids] = process.argv.slice(2);
if (!out) { console.error('usage: node demo/run-questions.ts OUT_DIR [question-id ...]'); process.exit(2); }
mkdirSync(out, { recursive: true });
let failed = 0;
for (const q of QUESTIONS.filter((q) => !ids.length || ids.includes(q.id))) {
  console.log(`\n=== ${q.id}: ${q.question}`);
  const engine = await engineWithData();
  let n = 0;
  for (const s of q.steps) {
    if (s.tool === 'sandcast') {
      const r = engine.run(s.input);
      const text = formatResult(r).split('\n');
      console.log(text.slice(0, r.ok ? 6 : 4).join('\n'));
      if (!r.ok) { failed++; break; }
    } else {
      const r = await renderChart(engine, s.tool, s.input);
      console.log(r.text);
      if (!r.ok) { failed++; break; }
      const f = path.join(out, `${q.id}-${++n}.png`);
      writeFileSync(f, svgToPng(r.svg));
      writeFileSync(f.replace(/png$/, 'svg'), r.svg);
      console.log(`image: ${path.resolve(f)}`);
    }
  }
}
if (failed) { console.error(`\n${failed} question(s) failed`); process.exit(1); }
