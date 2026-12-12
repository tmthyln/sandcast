// Differential testing of sandcast's `sh` against reference (GNU coreutils / sed / grep, util-linux,
// jq) implementations. Each case runs twice: once through our shell, with fixtures loaded as text
// handles, and once through real bash in a temp directory where the same fixtures are files.
// We compare stdout, exit status and every handle/file the script created or changed.
//
// Reference results are also recorded to golden.json, so the suite still guards against
// regressions on machines without the GNU tools (e.g. macOS without `brew install coreutils`).
// When the tools are present, a golden entry that disagrees with the live tools fails the test;
// re-record with `npm run test:parity:record`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Engine } from '../../src/engine.ts';
import { runShell, stripExt, type ShellEnv } from '../../src/shell/run.ts';
import { parse } from '../../src/shell/parse.ts';
import { SandcastError } from '../../src/types.ts';

export interface Outcome {
  stdout: string;
  /** Exit status. When `failed` is set, only "non-zero" is meaningful. */
  code: number;
  /** The reference wrote to stderr: we only require that sandcast fails too. */
  failed: boolean;
  /** Files/handles that were created or modified, by name (extension stripped). */
  changed: Record<string, string>;
}

/** Reference tools, the version banner that proves we have the right implementation, and the
 * names to look for (GNU tools are `g`-prefixed on macOS/BSD with Homebrew). */
const REFERENCE: Record<string, { banner: RegExp; flag?: string; names?: string[] }> = {
  cat: { banner: /GNU coreutils/ }, head: { banner: /GNU coreutils/ }, tail: { banner: /GNU coreutils/ },
  cut: { banner: /GNU coreutils/ }, sort: { banner: /GNU coreutils/ }, uniq: { banner: /GNU coreutils/ },
  wc: { banner: /GNU coreutils/ }, tr: { banner: /GNU coreutils/ }, seq: { banner: /GNU coreutils/ },
  nl: { banner: /GNU coreutils/ }, tac: { banner: /GNU coreutils/ }, paste: { banner: /GNU coreutils/ },
  tee: { banner: /GNU coreutils/ }, echo: { banner: /GNU coreutils/ }, printf: { banner: /GNU coreutils/ },
  true: { banner: /GNU coreutils/ }, false: { banner: /GNU coreutils/ },
  sed: { banner: /GNU sed/ }, grep: { banner: /GNU grep/ },
  egrep: { banner: /GNU grep/, names: ['egrep'] }, fgrep: { banner: /GNU grep/, names: ['fgrep'] },
  rev: { banner: /util-linux/, names: ['rev'] }, column: { banner: /util-linux/, names: ['column'] },
  jq: { banner: /^jq-1\.(7|8)/, names: ['jq'] },
};

function which(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const p = join(dir, name);
    if (dir && existsSync(p)) return p;
  }
  return undefined;
}

export interface Reference {
  bash: string;
  bin: string;
  available: Set<string>;
  versions: Record<string, string>;
}

/** Locate GNU tools and link them into a private bin dir, which becomes the reference PATH. */
export function findReference(): Reference | undefined {
  if (process.env.PARITY_NO_REFERENCE) return undefined;
  const bash = which('bash');
  if (!bash) return undefined;
  const bin = mkdtempSync(join(tmpdir(), 'sandcast-ref-bin-'));
  const available = new Set<string>();
  const versions: Record<string, string> = {};
  for (const [tool, spec] of Object.entries(REFERENCE)) {
    for (const cand of spec.names ?? [`g${tool}`, tool]) {
      const path = which(cand);
      if (!path) continue;
      const r = spawnSync(path, [spec.flag ?? '--version'], { encoding: 'utf8' });
      // egrep/fgrep print a deprecation warning, then defer to grep
      const banner = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      if (!spec.banner.test(banner) && !(tool === 'egrep' || tool === 'fgrep')) continue;
      symlinkSync(path, join(bin, tool));
      available.add(tool);
      versions[tool] = banner.split('\n')[0];
      break;
    }
  }
  return { bash, bin, available, versions };
}

/** Builtins that would shadow the reference binaries; true/false behave identically. */
const BASH_PRELUDE = 'enable -n echo printf; ';

function diffFiles(before: Record<string, string>, after: Record<string, string>): Record<string, string> {
  const changed: Record<string, string> = {};
  for (const [k, v] of Object.entries(after)) if (before[k] !== v) changed[k] = v;
  return changed;
}

export function runReference(ref: Reference, script: string, files: Record<string, string>): Outcome {
  const dir = mkdtempSync(join(tmpdir(), 'sandcast-ref-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const r = spawnSync(ref.bash, ['--noprofile', '--norc', '-c', BASH_PRELUDE + script], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: ref.bin, LC_ALL: 'C.UTF-8', HOME: dir },
      input: '',
      timeout: 10_000,
    });
    if (r.error) throw r.error;
    const after: Record<string, string> = {};
    for (const f of readdirSync(dir)) after[stripExt(f)] = readFileSync(join(dir, f), 'utf8');
    return { stdout: r.stdout, code: r.status ?? -1, failed: r.stderr !== '', changed: diffFiles(files, after) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function runOurs(engine: Engine, script: string, files: Record<string, string>): Outcome & { stderr: string } {
  for (const h of engine.list()) engine.drop(h.name);
  for (const [name, text] of Object.entries(files)) {
    const r = engine.load(name, text, { format: 'text' });
    if (!r.ok) throw new Error(`could not load fixture ${name}: ${r.error}`);
  }
  // The engine's real ShellEnv (private), so jq formatting and handle writes are the shipped code.
  const env = (engine as unknown as { shellEnv(notes: string[]): ShellEnv }).shellEnv([]);
  let stdout = '';
  let stderr = '';
  let code: number;
  try {
    const r = runShell(script, env, 16 << 20);
    ({ stdout, stderr } = r);
    code = r.exitCode;
  } catch (e) {
    if (!(e instanceof SandcastError)) throw e;
    stderr = e.message;
    code = 2;
  }
  const after = Object.fromEntries(engine.list().map((h) => [h.name, env.read(h.name)]));
  return { stdout, stderr, code, failed: code !== 0 && stderr !== '', changed: diffFiles(files, after) };
}

/** Commands a script runs, so we know which reference tools it needs. */
export function commandsOf(script: string): string[] {
  try {
    return parse(script).flatMap((ao) => [ao.first, ...ao.rest.map((r) => r.pipeline)]).flat().map((c) => c.argv[0]);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- golden file

export const GOLDEN_PATH = join(import.meta.dirname, 'golden.json');
export type Golden = Record<string, Outcome>;

export function loadGolden(): Golden {
  return existsSync(GOLDEN_PATH) ? JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) : {};
}

export function saveGolden(g: Golden): void {
  mkdirSync(import.meta.dirname, { recursive: true });
  const sorted = Object.fromEntries(Object.keys(g).sort().map((k) => [k, g[k]]));
  writeFileSync(GOLDEN_PATH, JSON.stringify(sorted, null, 1) + '\n');
}
