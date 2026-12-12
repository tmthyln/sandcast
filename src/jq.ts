// jq (jq 1.8 compiled to WASM). jq-wasm runs against an isolated in-memory filesystem, but we
// still allowlist CLI flags so programs can't name files or tweak the runtime.
import type { Jq } from 'jq-wasm';
import { SandcastError } from './types.ts';

/** Flags that only change parsing/printing. */
const NOARG_FLAGS = new Set([
  '-r', '--raw-output', '-j', '--join-output', '-a', '--ascii-output', '-c', '--compact-output',
  '-s', '--slurp', '-n', '--null-input', '-R', '--raw-input', '-S', '--sort-keys', '-e', '--exit-status',
  '--tab', '--raw-output0',
]);
const ARG_FLAGS = new Set(['--arg', '--argjson']); // each takes NAME VALUE
const RAW_OUTPUT = new Set(['-r', '--raw-output', '-j', '--join-output', '--raw-output0']);

export interface JqOutput {
  /** Parsed output values (when output is JSON). */
  values?: unknown[];
  /** Raw stdout text (when -r/-j was given). */
  text?: string;
  /** jq's exit status (non-zero without an error under -e, for false/null last output). */
  exitCode: number;
}

export interface JqVar {
  name: string;
  json: string;
}

/** Split combined short flags like `-rc` into `-r -c`. */
export function expandFlags(flags: string[]): string[] {
  const out: string[] = [];
  for (const f of flags) {
    if (/^-[a-zA-Z]{2,}$/.test(f)) for (const ch of f.slice(1)) out.push('-' + ch);
    else out.push(f);
  }
  return out;
}

export function checkFlags(flags: string[]): void {
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i];
    if (NOARG_FLAGS.has(f)) continue;
    if (ARG_FLAGS.has(f)) {
      if (flags[i + 2] === undefined) throw new SandcastError(`jq: ${f} needs NAME and VALUE`);
      i += 2;
      continue;
    }
    throw new SandcastError(
      `jq: flag ${f} is not supported`,
      'Supported: -r -j -c -s -n -R -S -e -a --tab --arg NAME VALUE --argjson NAME JSON. Reference other handles as $name.',
    );
  }
}

export function runJq(jq: Jq, input: string | null, program: string, flags: string[], vars: JqVar[]): JqOutput {
  checkFlags(flags);
  if (/(^|[^\w.$])(import|include)\s*"/.test(program)) {
    throw new SandcastError('jq: modules (import/include) are not available');
  }
  const all = [...flags];
  if (input === null && !all.includes('-n') && !all.includes('--null-input')) all.push('-n');
  for (const v of vars) all.push('--argjson', v.name, v.json);
  const raw = all.some((f) => RAW_OUTPUT.has(f));
  if (!raw) all.push('-c');
  const res = jq.raw(input ?? 'null', program, all);
  if (res.exitCode !== 0 && res.stderr) {
    throw new SandcastError(res.stderr.replace(/\n+$/, '').replace(/^jq: error \(at [^)]*\): /, 'jq: '));
  }
  if (raw) {
    // jq-wasm trims the final newline; restore it unless output is joined (-j).
    const joined = all.includes('-j') || all.includes('--join-output') || all.includes('--raw-output0');
    return { text: res.stdout && !joined && !res.stdout.endsWith('\n') ? res.stdout + '\n' : res.stdout, exitCode: res.exitCode };
  }
  const values: unknown[] = [];
  for (const line of res.stdout.split('\n')) if (line !== '') values.push(JSON.parse(line));
  return { values, exitCode: res.exitCode };
}
