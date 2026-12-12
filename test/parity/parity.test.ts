// Behavioural parity of `sh` with GNU coreutils/sed/grep, util-linux and jq. See harness.ts.
//   npm run test:parity          compare against live reference tools (or golden.json without them)
//   npm run test:parity:record   re-record golden.json from the live tools
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNodeEngine } from '../../src/node.ts';
import type { Engine } from '../../src/engine.ts';
import { CASES, DIVERGENT, FIXTURES, REJECTED } from './cases.ts';
import { commandsOf, findReference, loadGolden, runOurs, runReference, saveGolden, type Golden, type Outcome } from './harness.ts';

const RECORD = !!process.env.PARITY_RECORD;
const ref = findReference();
const golden = loadGolden();
const recorded: Golden = RECORD ? {} : golden;

let engine: Engine;
beforeAll(async () => {
  engine = await createNodeEngine();
});
afterAll(() => {
  if (RECORD) saveGolden(recorded);
});

if (RECORD && !ref) throw new Error('PARITY_RECORD needs bash and the GNU reference tools on PATH');

/** What the reference does: live when its tools are installed, else the recorded result. */
function expected(script: string): { outcome: Outcome; live: boolean } {
  const needs = commandsOf(script).filter((c) => !['true', 'false'].includes(c));
  if (ref && needs.every((c) => ref.available.has(c))) {
    const outcome = runReference(ref, script, FIXTURES);
    if (RECORD) recorded[script] = outcome;
    return { outcome, live: true };
  }
  if (RECORD) throw new Error(`cannot record ${JSON.stringify(script)}: missing reference tool among ${needs.join(', ')}`);
  const g = golden[script];
  if (!g) throw new Error(`no reference tools for ${JSON.stringify(script)} and no golden entry; run npm run test:parity:record`);
  return { outcome: g, live: false };
}

describe('sh parity with reference tools', () => {
  it.each(CASES)('%s', (script) => {
    const { outcome: want, live } = expected(script);
    const got = runOurs(engine, script, FIXTURES);
    if (want.failed) {
      expect(got.code, `reference failed, sandcast should too; got stdout ${JSON.stringify(got.stdout)}`).not.toBe(0);
    } else {
      expect({ stdout: got.stdout, code: got.code, changed: got.changed }, got.stderr && `stderr: ${got.stderr}`)
        .toEqual({ stdout: want.stdout, code: want.code, changed: want.changed });
    }
    if (live && !RECORD && golden[script]) {
      expect(golden[script], 'golden.json is stale for this reference toolset; run npm run test:parity:record').toEqual(want);
    }
  });

  it('has no golden entries for removed cases', () => {
    if (RECORD) return;
    const extra = Object.keys(golden).filter((k) => !CASES.includes(k));
    expect(extra, 'run npm run test:parity:record to prune').toEqual([]);
  });
});

describe('sh refuses loudly what it does not implement', () => {
  it.each(REJECTED)('%s', (script) => {
    const got = runOurs(engine, script, FIXTURES);
    expect(got.code, `expected a failure, got stdout ${JSON.stringify(got.stdout)}`).not.toBe(0);
    expect(got.stderr).not.toBe('');
  });
});

describe('sh deliberate divergences', () => {
  it.each(DIVERGENT)('%s', (script, stdout) => {
    expect(runOurs(engine, script, FIXTURES)).toMatchObject({ stdout, code: 0 });
  });
});
