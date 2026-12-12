import { SandcastError } from '../types.ts';
import { closest } from '../values.ts';
import { parse, type Command, type Pipeline } from './parse.ts';
import { COMMANDS, UNSUPPORTED, type CmdResult } from './commands.ts';

/** What the shell can see of the engine. Handles appear as files. */
export interface ShellEnv {
  exists(name: string): boolean;
  names(): string[];
  read(name: string): string;
  write(name: string, text: string): void;
  jq(program: string, flags: string[], file: string | undefined, stdin: string | null): { out: string; code: number };
  sql(program: string, stdin: string | null, format: 'csv' | 'json' | 'table'): string;
  list(): string;
  describe(name: string): string;
}

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  hint?: string;
}

export function runShell(src: string, env: ShellEnv, maxBytes: number): ShellResult {
  const script = parse(src);
  let stdout = '';
  let stderr = '';
  let code = 0;
  let hint: string | undefined;

  const runPipeline = (pl: Pipeline): number => {
    let data: string | null = null;
    let last = 0;
    for (let i = 0; i < pl.length; i++) {
      const cmd = pl[i];
      if (cmd.in !== undefined) data = readHandle(env, cmd.in);
      const r = runCommand(cmd, data, env);
      if (r.hint) hint ??= r.hint;
      let out = r.out;
      if (cmd.mergeErr) out += r.err;
      else if (!cmd.discardErr && r.err) stderr += r.err.endsWith('\n') ? r.err : r.err + '\n';
      if (out.length > maxBytes) throw new SandcastError(`shell: output of ${cmd.argv[0]} exceeds ${maxBytes} bytes`);
      if (cmd.out) {
        const target = stripExt(cmd.out.name);
        const prev = cmd.out.append && env.exists(target) ? env.read(target) : '';
        env.write(target, prev + out);
        out = '';
      } else if (cmd.discardOut) out = '';
      data = out;
      last = r.code;
      if (i === pl.length - 1) {
        stdout += out;
        if (stdout.length > maxBytes) throw new SandcastError(`shell: output exceeds ${maxBytes} bytes`);
      }
    }
    return last;
  };

  for (const ao of script) {
    code = runPipeline(ao.first);
    for (const { op, pipeline } of ao.rest) {
      if ((op === '&&' && code === 0) || (op === '||' && code !== 0)) code = runPipeline(pipeline);
    }
  }
  return { stdout, stderr, exitCode: code, ...(hint ? { hint } : {}) };
}

/** `orders.csv` refers to handle `orders`, since agents habitually add extensions. */
export const stripExt = (n: string) => n.replace(/\.(csv|tsv|json|jsonl|ndjson|txt)$/i, '');

export function resolveHandle(env: ShellEnv, name: string): string {
  if (env.exists(name)) return name;
  if (env.exists(stripExt(name))) return stripExt(name);
  {
    const near = closest(stripExt(name), env.names());
    throw new SandcastError(
      `${name}: no such handle`,
      (near ? `Did you mean ${near}? ` : '') + `Handles act as files; available: ${env.names().join(', ') || '(none)'}`,
    );
  }
}

export const readHandle = (env: ShellEnv, name: string) => env.read(resolveHandle(env, name));

/** Expand unquoted globs against handle names; like bash, a pattern with no match stays literal. */
function expandGlobs(cmd: Command, env: ShellEnv): string[] {
  if (!cmd.globs) return cmd.argv;
  const names = env.names().filter((n) => !n.startsWith('__')).sort();
  return cmd.argv.flatMap((a, k) => {
    const g = cmd.globs![k];
    if (!g) return [a];
    const hits = names.filter((n) => g.test(n));
    return hits.length ? hits : [a];
  });
}

function runCommand(cmd: Command, stdin: string | null, env: ShellEnv): CmdResult {
  const [name, ...args] = expandGlobs(cmd, env);
  const impl = COMMANDS[name];
  if (!impl) {
    const why = UNSUPPORTED[name];
    const near = closest(name, Object.keys(COMMANDS));
    return {
      out: '',
      err: `${name}: ${why ? why[0] : 'command not found'}`,
      code: 127,
      hint: why?.[1] ?? `${near ? `Did you mean ${near}? ` : ''}Available commands: ${Object.keys(COMMANDS).sort().join(' ')}`,
    };
  }
  try {
    return impl(args, stdin, env, { stdinIsFile: cmd.in !== undefined });
  } catch (e) {
    if (e instanceof SandcastError) {
      const msg = e.message.startsWith(name + ':') ? e.message : `${name}: ${e.message}`;
      return { out: '', err: msg, code: 2, hint: e.hint };
    }
    throw e;
  }
}
