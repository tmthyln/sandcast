// Command-line harness for driving the playground's tools the way an agent would: sandcast
// plus the 24 chart tools, over the playground datasets. Used for dogfooding.
//
//   npm run build                                    # once: the harness uses dist/node.js
//   node demo/cli.ts tools                           # tool definitions (JSON)
//   node demo/cli.ts datasets                        # the dataset catalog an agent is given
//   node demo/cli.ts -s DIR call sandcast '{"lang":"sh","program":"ls"}'
//   node demo/cli.ts -s DIR call chart_heatmap - < input.json   # input on stdin
//
// State lives in the session directory DIR: successful sandcast calls are journaled and replayed
// on the next invocation, so handles persist across calls. Chart calls write DIR/chart-N.png
// and DIR/chart-N.svg and print the PNG path.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-ignore -- built output; run `npm run build` first.
import { formatResult, parseToolInput, sandcastTool, formatHandles } from '../dist/node.js';
import { chartToolDefs, isChartTool } from './charts/index.ts';
import { DATASETS } from './datasets/index.ts';
import { engineWithData, renderChart, svgToPng } from './harness.ts';

const args = process.argv.slice(2);
let session: string | undefined;
const si = args.findIndex((a) => a === '-s' || a === '--session');
if (si >= 0) { session = args[si + 1]; args.splice(si, 2); }
const [cmd, ...rest] = args;

const usage = () => {
  console.error('usage: node demo/cli.ts tools | datasets | -s DIR call TOOL (JSON | -) | -s DIR replay');
  process.exit(2);
};

const allTools = () => [sandcastTool, ...chartToolDefs];

async function main() {
  if (cmd === 'tools') { console.log(JSON.stringify(allTools(), null, 2)); return; }
  if (cmd === 'datasets') {
    const engine = await engineWithData();
    console.log(formatHandles(engine.list()));
    console.log('\nAbout each dataset:');
    for (const d of DATASETS) console.log(`- ${d.handle}: ${d.description}`);
    return;
  }
  if (!session || (cmd !== 'call' && cmd !== 'replay')) usage();
  mkdirSync(session!, { recursive: true });
  const journal = path.join(session!, 'journal.jsonl');
  const engine = await engineWithData();
  if (existsSync(journal)) {
    for (const line of readFileSync(journal, 'utf8').split('\n').filter(Boolean)) {
      const r = engine.run(JSON.parse(line));
      if (!r.ok) throw new Error(`replay failed for ${line}: ${r.error}`);
    }
  }
  if (cmd === 'replay') { console.log(formatHandles(engine.list())); return; }
  const [tool, raw] = rest;
  if (!tool || raw === undefined) usage();
  let input: unknown;
  try {
    input = JSON.parse(raw === '-' ? readFileSync(0, 'utf8') : raw);
  } catch (e) {
    console.log(`error: tool input is not valid JSON: ${(e as Error).message}`);
    return;
  }
  if (tool === 'sandcast') {
    const req = parseToolInput(input);
    if ('error' in req) { console.log(`error: ${req.error}`); return; }
    const r = engine.run(req);
    if (r.ok) appendFileSync(journal, JSON.stringify({ ...req, as: r.handle.name }) + '\n');
    console.log(formatResult(r));
    return;
  }
  if (!isChartTool(tool)) { console.log(`error: unknown tool ${JSON.stringify(tool)}`); return; }
  const r = await renderChart(engine, tool, input);
  console.log(r.text);
  if (r.ok) {
    const n = readdirSync(session!).filter((f) => /^chart-\d+\.png$/.test(f)).length + 1;
    const base = path.join(session!, `chart-${n}`);
    writeFileSync(`${base}.svg`, r.svg);
    writeFileSync(`${base}.png`, svgToPng(r.svg));
    console.log(`image: ${path.resolve(base)}.png`);
  }
}

main().catch((e) => { console.error(e?.stack ?? String(e)); process.exit(1); });
