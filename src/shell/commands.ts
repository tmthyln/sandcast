// Built-in commands. Each is a pure function of (args, stdin, env) -> (stdout, stderr, status).
// Regexes go through RE2 (re2js), which matches in linear time, so patterns can't cause ReDoS.
import { RE2JS } from 're2js';
import { SandcastError } from '../types.ts';
import { expandFlags } from '../jq.ts';
import { readHandle, resolveHandle, stripExt, type ShellEnv } from './run.ts';

export interface CmdResult {
  out: string;
  err: string;
  code: number;
  hint?: string;
}
type Cmd = (args: string[], stdin: string | null, env: ShellEnv) => CmdResult;

const ok = (out: string, code = 0): CmdResult => ({ out, err: '', code });
const usage = (msg: string, hint?: string) => new SandcastError(msg, hint);

// ---------------------------------------------------------------- helpers

function lines(text: string): string[] {
  if (text === '') return [];
  const ls = text.split('\n');
  if (ls[ls.length - 1] === '') ls.pop();
  return ls;
}
const unlines = (ls: string[]) => (ls.length ? ls.join('\n') + '\n' : '');

interface Opts {
  flags: Map<string, number>;
  vals: Map<string, string[]>;
  rest: string[];
  has(f: string): boolean;
  val(f: string): string | undefined;
  all(f: string): string[];
}

/**
 * GNU-style option parsing: combined short flags (-in), attached or separate values (-n5, -n 5),
 * long options via `long` (mapped to a short key), `--` to end options, permuted positionals.
 */
function getopt(args: string[], bool: string, withArg: string, long: Record<string, string> = {}): Opts {
  const flags = new Map<string, number>();
  const vals = new Map<string, string[]>();
  const rest: string[] = [];
  const setVal = (k: string, v: string) => vals.set(k, [...(vals.get(k) ?? []), v]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const [name, inline] = a.split(/=(.*)/s, 2) as [string, string | undefined];
      const raw = long[name];
      if (raw === undefined) throw usage(`unknown option ${name}`);
      // a leading '=' marks a valued long option with no short form
      const key = raw.startsWith('=') ? raw.slice(1) : raw;
      if (raw.startsWith('=') || withArg.includes(key)) {
        const v = inline ?? args[++i];
        if (v === undefined) throw usage(`option ${name} needs a value`);
        setVal(key, v);
      } else flags.set(key, (flags.get(key) ?? 0) + 1);
      continue;
    }
    if (a.length > 1 && a[0] === '-') {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (withArg.includes(c)) {
          const v = j + 1 < a.length ? a.slice(j + 1) : args[++i];
          if (v === undefined) throw usage(`option -${c} needs a value`);
          setVal(c, v);
          break;
        }
        if (!bool.includes(c)) throw usage(`unknown option -${c}`);
        flags.set(c, (flags.get(c) ?? 0) + 1);
      }
      continue;
    }
    rest.push(a);
  }
  return {
    flags, vals, rest,
    has: (f) => flags.has(f),
    val: (f) => vals.get(f)?.at(-1),
    all: (f) => vals.get(f) ?? [],
  };
}

/** Concatenated contents of the named handles, or stdin. */
function input(files: string[], stdin: string | null, env: ShellEnv): string {
  if (files.length) return files.map((f) => (f === '-' ? stdin ?? '' : readHandle(env, f))).join('');
  if (stdin === null) throw usage('no input', 'Pass a handle name (e.g. `grep foo orders`) or pipe data in.');
  return stdin;
}

function inputs(files: string[], stdin: string | null, env: ShellEnv): { name: string; text: string }[] {
  if (files.length) return files.map((f) => ({ name: f, text: f === '-' ? stdin ?? '' : readHandle(env, f) }));
  return [{ name: '(standard input)', text: input([], stdin, env) }];
}

function int(s: string | undefined, what: string): number {
  if (s === undefined || !/^[-+]?\d+$/.test(s)) throw usage(`invalid ${what}: ${JSON.stringify(s)}`);
  return parseInt(s, 10);
}

/** Convert a POSIX basic regex to extended syntax. */
function breToEre(p: string): string {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '[') {
      let j = i + 1;
      if (p[j] === '^') j++;
      if (p[j] === ']') j++;
      while (j < p.length && p[j] !== ']') j += p.startsWith('[:', j) ? p.indexOf(':]', j) + 2 - j : 1;
      out += p.slice(i, j + 1);
      i = j;
    } else if (c === '\\' && i + 1 < p.length) {
      const d = p[++i];
      out += '(){}|+?'.includes(d) ? d : '\\' + d;
    } else if ('(){}|+?'.includes(c)) out += '\\' + c;
    else if (c === '*' && (i === 0 || (i === 1 && p[0] === '^'))) out += '\\*';
    else out += c;
  }
  return out;
}

type ReMode = 'bre' | 'ere' | 'fixed';
function compileRe(pattern: string, mode: ReMode, o: { icase?: boolean; word?: boolean; line?: boolean } = {}): RE2JS {
  let src = mode === 'fixed' ? RE2JS.quote(pattern) : mode === 'bre' ? breToEre(pattern) : pattern;
  if (mode !== 'fixed' && /(^|[^\\])\\[1-9]/.test(src)) {
    throw usage('backreferences (\\1) are not supported in patterns', 'Regexes use RE2 syntax: no backreferences or lookaround.');
  }
  if (o.word) src = `\\b(?:${src})\\b`;
  if (o.line) src = `^(?:${src})$`;
  try {
    return RE2JS.compile(src, o.icase ? RE2JS.CASE_INSENSITIVE : 0);
  } catch (e) {
    throw usage(`invalid regular expression ${JSON.stringify(pattern)}: ${(e as Error).message}`, 'Regexes use RE2 syntax: no backreferences or lookaround.');
  }
}

const test = (re: RE2JS, s: string) => re.matcher(s).find();

// ---------------------------------------------------------------- commands

const cat: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'n', '');
  const text = input(o.rest, stdin, env);
  if (!o.has('n')) return ok(text);
  return ok(unlines(lines(text).map((l, i) => `${String(i + 1).padStart(6)}\t${l}`)));
};

/** Rewrite `-5` as `-n 5` for head/tail. */
const numShorthand = (args: string[]) => args.flatMap((a) => (/^-\d+$/.test(a) ? ['-n', a.slice(1)] : [a]));

const head: Cmd = (args, stdin, env) => {
  const o = getopt(numShorthand(args), 'qv', 'nc', { '--lines': 'n', '--bytes': 'c' });
  const files = inputs(o.rest, stdin, env);
  return ok(files.map(({ name, text }) => {
    const hdr = files.length > 1 ? `==> ${name} <==\n` : '';
    if (o.val('c') !== undefined) return hdr + text.slice(0, int(o.val('c'), 'byte count'));
    const n = int(o.val('n') ?? '10', 'line count');
    const ls = lines(text);
    return hdr + unlines(n >= 0 ? ls.slice(0, n) : ls.slice(0, Math.max(0, ls.length + n)));
  }).join('\n'));
};

const tail: Cmd = (args, stdin, env) => {
  const o = getopt(numShorthand(args), 'qv', 'nc', { '--lines': 'n', '--bytes': 'c' });
  const files = inputs(o.rest, stdin, env);
  return ok(files.map(({ name, text }) => {
    const hdr = files.length > 1 ? `==> ${name} <==\n` : '';
    if (o.val('c') !== undefined) return hdr + text.slice(-int(o.val('c'), 'byte count'));
    const spec = o.val('n') ?? '10';
    const ls = lines(text);
    if (spec.startsWith('+')) return hdr + unlines(ls.slice(Math.max(0, int(spec.slice(1), 'line count') - 1)));
    const n = Math.abs(int(spec, 'line count'));
    return hdr + unlines(n === 0 ? [] : ls.slice(-n));
  }).join('\n'));
};

function parseList(spec: string): (i: number) => boolean {
  const ranges = spec.split(',').map((part) => {
    const m = /^(\d*)(-?)(\d*)$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw usage(`invalid list ${JSON.stringify(spec)}`, 'Use forms like 1,3 or 2-4 or 3- (1-based).');
    const lo = m[1] ? +m[1] : 1;
    const hi = m[2] ? (m[3] ? +m[3] : Infinity) : lo;
    if (lo < 1) throw usage('fields and positions are numbered from 1');
    return [lo, hi] as const;
  });
  return (i) => ranges.some(([lo, hi]) => i >= lo && i <= hi);
}

const cut: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'sn', 'dfcb', {
    '--delimiter': 'd', '--fields': 'f', '--characters': 'c', '--bytes': 'b',
    '--only-delimited': 's', '--complement': 'complement', '--output-delimiter': '=od',
  });
  const complement = o.has('complement');
  const text = input(o.rest, stdin, env);
  const listSpec = o.val('f') ?? o.val('c') ?? o.val('b');
  if (!listSpec) throw usage('you must specify a list of fields (-f) or characters (-c)', 'e.g. cut -d, -f1,3 orders');
  const inList0 = parseList(listSpec);
  const inList = complement ? (i: number) => !inList0(i) : inList0;
  if (o.val('f') !== undefined) {
    const d = o.val('d') ?? '\t';
    if (d.length !== 1) throw usage('the delimiter must be a single character', `Got ${JSON.stringify(d)}. For tabs use -d $'\\t'. For quoted CSV, use sql instead.`);
    const od = o.val('od') ?? d;
    const out: string[] = [];
    for (const l of lines(text)) {
      if (!l.includes(d)) {
        if (!o.has('s')) out.push(l);
        continue;
      }
      out.push(l.split(d).filter((_, i) => inList(i + 1)).join(od));
    }
    return ok(unlines(out));
  }
  return ok(unlines(lines(text).map((l) => Array.from(l).filter((_, i) => inList(i + 1)).join(''))));
};

const grep: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'ivcnoEFGwxlLhHqsPrz', 'meABCf', {
    '--ignore-case': 'i', '--invert-match': 'v', '--count': 'c', '--line-number': 'n', '--only-matching': 'o',
    '--extended-regexp': 'E', '--fixed-strings': 'F', '--word-regexp': 'w', '--line-regexp': 'x',
    '--files-with-matches': 'l', '--no-filename': 'h', '--with-filename': 'H', '--quiet': 'q', '--silent': 'q',
    '--max-count': 'm', '--regexp': 'e', '--after-context': 'A', '--before-context': 'B', '--context': 'C',
  });
  if (o.has('f')) throw usage('-f (patterns from file) is not supported', 'Pass patterns with -e PATTERN (repeatable).');
  const pats = o.all('e').length ? o.all('e') : o.rest.length ? [o.rest.shift()!] : [];
  if (!pats.length) throw usage('no pattern given', 'Usage: grep [-ivcnoEFwx] PATTERN [handle...]');
  const mode: ReMode = o.has('F') ? 'fixed' : o.has('E') || o.has('P') ? 'ere' : 'bre';
  const res = pats.flatMap((p) => p.split('\n')).map((p) => compileRe(p, mode, { icase: o.has('i'), word: o.has('w'), line: o.has('x') }));
  const files = inputs(o.rest, stdin, env);
  const showName = o.has('H') || (files.length > 1 && !o.has('h'));
  const max = o.val('m') !== undefined ? int(o.val('m'), 'max count') : Infinity;
  const after = int(o.val('A') ?? o.val('C') ?? '0', 'context');
  const before = int(o.val('B') ?? o.val('C') ?? '0', 'context');
  const invert = o.has('v');
  const out: string[] = [];
  let any = false;
  for (const { name, text } of files) {
    const ls = lines(text);
    const prefix = (i: number, sep: string) => (showName ? name + sep : '') + (o.has('n') ? `${i + 1}${sep}` : '');
    const selected: number[] = [];
    for (let i = 0; i < ls.length && selected.length < max; i++) {
      if (res.some((re) => test(re, ls[i])) !== invert) selected.push(i);
    }
    if (selected.length) any = true;
    if (o.has('q')) continue;
    if (o.has('l')) { if (selected.length) out.push(name); continue; }
    if (o.has('L')) { if (!selected.length) out.push(name); continue; }
    if (o.has('c')) { out.push((showName ? name + ':' : '') + selected.length); continue; }
    if (o.has('o')) {
      if (invert) continue;
      for (const i of selected) {
        for (const re of res) {
          const m = re.matcher(ls[i]);
          while (m.find()) if (m.end() > m.start()) out.push(prefix(i, ':') + m.group(0));
        }
      }
      continue;
    }
    if (!after && !before) {
      for (const i of selected) out.push(prefix(i, ':') + ls[i]);
      continue;
    }
    const sel = new Set(selected);
    let lastPrinted = -1;
    let lastSel = -Infinity;
    for (let i = 0; i < ls.length; i++) {
      if (sel.has(i)) lastSel = i;
      const nextSel = selected.find((s) => s >= i);
      const inCtx = sel.has(i) || i - lastSel <= after || (nextSel !== undefined && nextSel - i <= before);
      if (!inCtx) continue;
      if (lastPrinted >= 0 && i > lastPrinted + 1) out.push('--');
      out.push(prefix(i, sel.has(i) ? ':' : '-') + ls[i]);
      lastPrinted = i;
    }
  }
  return ok(unlines(out), any ? 0 : 1);
};

interface KeyDef { start: number; startChar: number; end: number; endChar: number; opts: string }

function parseKey(k: string): KeyDef {
  const m = /^(\d+)(?:\.(\d+))?([bdfghinMrRV]*)(?:,(\d+)(?:\.(\d+))?([bdfghinMrRV]*))?$/.exec(k);
  if (!m) throw usage(`invalid key ${JSON.stringify(k)}`, 'Use -k N or -k N,M with optional type letters, e.g. -k2,2n.');
  return {
    start: +m[1], startChar: m[2] ? +m[2] : 0,
    end: m[4] ? +m[4] : Infinity, endChar: m[5] ? +m[5] : 0,
    opts: (m[3] ?? '') + (m[6] ?? ''),
  };
}

const HUMAN: Record<string, number> = { '': 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };
function numOf(s: string, mode: string): number {
  if (mode === 'h') {
    const m = /^\s*([-+]?\d*\.?\d+)\s*([KMGTPE]?)/i.exec(s);
    return m ? parseFloat(m[1]) * HUMAN[m[2].toUpperCase()] : 0;
  }
  const m = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s);
  return m ? parseFloat(m[0]) : 0;
}

const sort: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'nrufbghVsdiMR', 'tko', {
    '--numeric-sort': 'n', '--reverse': 'r', '--unique': 'u', '--ignore-case': 'f', '--human-numeric-sort': 'h',
    '--general-numeric-sort': 'g', '--version-sort': 'V', '--stable': 's', '--field-separator': 't', '--key': 'k',
  });
  if (o.has('o')) throw usage('-o is not supported', 'Redirect instead: sort ... > name');
  const t = o.val('t');
  if (t !== undefined && t.length !== 1) throw usage('the field separator must be a single character');
  const keys = o.all('k').map(parseKey);
  const globalOpts = [...o.flags.keys()].join('');
  const fieldsOf = (l: string) => (t !== undefined ? l.split(t) : l.trim().split(/\s+/));
  const keyText = (l: string, k: KeyDef) => {
    const f = fieldsOf(l);
    const sel = f.slice(k.start - 1, k.end === Infinity ? undefined : k.end);
    let s = sel.join(t ?? ' ');
    if (k.startChar) s = s.slice(k.startChar - 1);
    return s;
  };
  // Decorate each line once with its sort keys (text, or number for numeric modes) so that
  // comparisons don't re-split lines: O(n) key extraction instead of O(n log n).
  const specs = (keys.length ? keys : [null]).map((k) => {
    const opts = k ? k.opts || globalOpts : globalOpts; // as in GNU sort, own letters override global ones
    const mode = opts.includes('h') ? 'h' : opts.includes('n') || opts.includes('g') ? 'n' : opts.includes('V') ? 'V' : 's';
    return { k, mode, rev: opts.includes('r') ? -1 : 1, fold: opts.includes('f'), blank: opts.includes('b') };
  });
  type Dec = { line: string; keys: (string | number)[] };
  const decorate = (line: string): Dec => ({
    line,
    keys: specs.map(({ k, mode, fold, blank }) => {
      let s = k ? keyText(line, k) : line;
      if (mode === 'n' || mode === 'h') return numOf(s, mode);
      if (fold) s = s.toUpperCase();
      if (blank) s = s.trimStart();
      return s;
    }),
  });
  const keyCmp = (a: Dec, b: Dec): number => {
    for (let i = 0; i < specs.length; i++) {
      const x = a.keys[i];
      const y = b.keys[i];
      const r = specs[i].mode === 'V'
        ? (x as string).localeCompare(y as string, undefined, { numeric: true })
        : x < y ? -1 : x > y ? 1 : 0;
      if (r) return r * specs[i].rev;
    }
    return 0;
  };
  const lastResort = !o.has('s') && !o.has('u');
  const reverse = o.has('r') ? -1 : 1;
  const full = (a: Dec, b: Dec) => {
    const r = keyCmp(a, b);
    if (r || !lastResort) return r;
    return (a.line < b.line ? -1 : a.line > b.line ? 1 : 0) * reverse;
  };
  let ds = lines(input(o.rest, stdin, env)).map(decorate).sort(full);
  if (o.has('u')) ds = ds.filter((d, i) => i === 0 || keyCmp(ds[i - 1], d) !== 0);
  return ok(unlines(ds.map((d) => d.line)));
};

const uniq: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'cdui', 'fs', { '--count': 'c', '--repeated': 'd', '--unique': 'u', '--ignore-case': 'i' });
  const skipF = int(o.val('f') ?? '0', 'field count');
  const skipC = int(o.val('s') ?? '0', 'char count');
  const keyOf = (l: string) => {
    let s = l;
    if (skipF) s = s.replace(new RegExp(`^(\\s*\\S+){${skipF}}`), '');
    if (skipC) s = s.slice(skipC);
    return o.has('i') ? s.toLowerCase() : s;
  };
  const groups: [string, number][] = [];
  for (const l of lines(input(o.rest, stdin, env))) {
    const g = groups[groups.length - 1];
    if (g && keyOf(g[0]) === keyOf(l)) g[1]++;
    else groups.push([l, 1]);
  }
  const out = groups
    .filter(([, n]) => (o.has('d') ? n > 1 : o.has('u') ? n === 1 : true))
    .map(([l, n]) => (o.has('c') ? `${String(n).padStart(7)} ${l}` : l));
  return ok(unlines(out));
};

const wc: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'lwcm', '', { '--lines': 'l', '--words': 'w', '--bytes': 'c', '--chars': 'm' });
  const sel = ['l', 'w', 'm', 'c'].filter((f) => o.has(f));
  const which = sel.length ? sel : ['l', 'w', 'c'];
  const files = inputs(o.rest, stdin, env);
  const counts = (text: string) => ({
    l: (text.match(/\n/g) ?? []).length,
    w: (text.match(/\S+/g) ?? []).length,
    m: Array.from(text).length,
    c: new TextEncoder().encode(text).length,
  });
  const fmt = (c: Record<string, number>, name?: string) => {
    const nums = which.map((f) => (which.length === 1 && !name ? String(c[f]) : String(c[f]).padStart(7)));
    return nums.join(' ') + (name ? ` ${name}` : '');
  };
  const out: string[] = [];
  const total: Record<string, number> = { l: 0, w: 0, m: 0, c: 0 };
  for (const f of files) {
    const c = counts(f.text);
    for (const k in total) total[k] += (c as any)[k];
    out.push(fmt(c, o.rest.length ? f.name : undefined));
  }
  if (files.length > 1) out.push(fmt(total, 'total'));
  return ok(unlines(out));
};

const CLASSES: Record<string, string> = {
  alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z',
  space: ' \t\n\r\f\v', blank: ' \t', punct: '!-/:-@[-`{-~', xdigit: '0-9A-Fa-f',
};
function expandSet(s: string): string[] {
  s = s.replace(/\[:(\w+):\]/g, (m, name) => {
    if (!CLASSES[name]) throw usage(`unknown class ${m}`);
    return CLASSES[name];
  });
  const chars: string[] = [];
  const src = Array.from(s.replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', '\\': '\\' } as any)[c] ?? c));
  for (let i = 0; i < src.length; i++) {
    if (src[i + 1] === '-' && i + 2 < src.length) {
      const a = src[i].codePointAt(0)!;
      const b = src[i + 2].codePointAt(0)!;
      for (let c = a; c <= b; c++) chars.push(String.fromCodePoint(c));
      i += 2;
    } else chars.push(src[i]);
  }
  return chars;
}

const tr: Cmd = (args, stdin) => {
  const o = getopt(args, 'dscC', '');
  if (stdin === null) throw usage('tr reads only from stdin', 'e.g. cat notes | tr a-z A-Z');
  const [s1, s2] = o.rest;
  if (s1 === undefined) throw usage('missing operand');
  const set1 = new Set(expandSet(s1));
  const complement = o.has('c') || o.has('C');
  const inSet1 = (ch: string) => set1.has(ch) !== complement;
  let chars = Array.from(stdin);
  if (o.has('d')) chars = chars.filter((ch) => !inSet1(ch));
  else if (s2 !== undefined) {
    const a = expandSet(s1);
    const b = expandSet(s2);
    const map = new Map<string, string>();
    a.forEach((ch, i) => map.set(ch, b[Math.min(i, b.length - 1)]));
    chars = chars.map((ch) => map.get(ch) ?? ch);
  } else if (!o.has('s')) throw usage('missing second set', 'Usage: tr SET1 SET2, tr -d SET1, tr -s SET1');
  if (o.has('s')) {
    const squeeze = new Set(s2 !== undefined && !o.has('d') ? expandSet(s2) : [...set1]);
    chars = chars.filter((ch, i) => !(i > 0 && ch === chars[i - 1] && (complement && s2 === undefined ? !set1.has(ch) : squeeze.has(ch))));
  }
  return ok(chars.join(''));
};

// --- sed

type Addr = { t: 'line'; n: number } | { t: 'last' } | { t: 're'; re: RE2JS };
interface SedCmd {
  a1?: Addr;
  a2?: Addr;
  neg: boolean;
  op: string;
  re?: RE2JS;
  repl?: (string | number)[];
  global?: boolean;
  nth?: number;
  print?: boolean;
  text?: string;
  y?: Map<string, string>;
  active?: boolean;
  endLine?: number;
}

function parseSed(script: string, mode: ReMode): SedCmd[] {
  const cmds: SedCmd[] = [];
  let i = 0;
  const ws = () => { while (i < script.length && /[ \t]/.test(script[i])) i++; };
  const delimited = (d: string): string => {
    let s = '';
    while (i < script.length && script[i] !== d) {
      if (script[i] === '\\' && script[i + 1] === d) { s += d === '/' || !/[.*[\]^$\\+?(){}|]/.test(d) ? d : '\\' + d; i += 2; }
      else if (script[i] === '\\' && i + 1 < script.length) { s += script[i] + script[i + 1]; i += 2; }
      else s += script[i++];
    }
    if (script[i] !== d) throw usage(`unterminated expression in ${JSON.stringify(script)}`);
    i++;
    return s;
  };
  const addr = (): Addr | undefined => {
    if (/\d/.test(script[i] ?? '')) {
      const m = /^\d+/.exec(script.slice(i))!;
      i += m[0].length;
      return { t: 'line', n: +m[0] };
    }
    if (script[i] === '$') { i++; return { t: 'last' }; }
    if (script[i] === '/' || script[i] === '\\') {
      const d = script[i] === '\\' ? script[++i] : '/';
      i++;
      const pat = delimited(d);
      const icase = script[i] === 'I' ? (i++, true) : false;
      return { t: 're', re: compileRe(pat, mode, { icase }) };
    }
    return undefined;
  };
  while (i < script.length) {
    ws();
    if (script[i] === ';' || script[i] === '\n') { i++; continue; }
    if (i >= script.length) break;
    const c: SedCmd = { neg: false, op: '' };
    c.a1 = addr();
    if (c.a1 && script[i] === ',') { i++; c.a2 = addr(); if (!c.a2) throw usage('bad address range'); }
    ws();
    if (script[i] === '!') { c.neg = true; i++; ws(); }
    c.op = script[i++] ?? '';
    switch (c.op) {
      case 's': {
        const d = script[i++];
        const pat = delimited(d);
        const rep = delimited(d);
        let flags = '';
        while (i < script.length && /[gpiI0-9]/.test(script[i])) flags += script[i++];
        if (script[i] === 'w' || script[i] === 'e') throw usage(`s///${script[i]} is not supported`);
        c.re = compileRe(pat, mode, { icase: /[iI]/.test(flags) });
        c.global = flags.includes('g');
        c.print = flags.includes('p');
        c.nth = /\d+/.test(flags) ? +/\d+/.exec(flags)![0] : 1;
        c.repl = [];
        let lit = '';
        for (let j = 0; j < rep.length; j++) {
          const ch = rep[j];
          if (ch === '\\' && j + 1 < rep.length) {
            const n = rep[++j];
            if (/\d/.test(n)) { c.repl.push(lit, +n); lit = ''; }
            else lit += ({ n: '\n', t: '\t' } as any)[n] ?? n;
          } else if (ch === '&') { c.repl.push(lit, 0); lit = ''; }
          else lit += ch;
        }
        c.repl.push(lit);
        break;
      }
      case 'y': {
        const d = script[i++];
        const a = Array.from(delimited(d));
        const b = Array.from(delimited(d));
        if (a.length !== b.length) throw usage('y/// strings must be the same length');
        c.y = new Map(a.map((ch, k) => [ch, b[k]]));
        break;
      }
      case 'a': case 'i': case 'c': {
        if (script[i] === '\\') i++;
        if (script[i] === '\n') i++;
        ws();
        let text = '';
        while (i < script.length && script[i] !== '\n') text += script[i++];
        c.text = text;
        break;
      }
      case 'd': case 'p': case 'q': case 'Q': case '=': case 'n':
        break;
      case '{': case '}':
        throw usage('sed blocks { } are not supported', 'Split into several -e expressions, or use grep/sql.');
      default:
        throw usage(`unsupported sed command ${JSON.stringify(c.op)}`, 'Supported: s y d p q Q = a i c, with line, $, /re/ and range addresses.');
    }
    cmds.push(c);
  }
  return cmds;
}

function substitute(line: string, c: SedCmd): string | null {
  const m = c.re!.matcher(line);
  let out = '';
  let last = 0;
  let count = 0;
  let did = false;
  while (m.find()) {
    count++;
    if (count >= c.nth! && (c.global || count === c.nth)) {
      out += line.slice(last, m.start());
      for (const part of c.repl!) {
        if (typeof part === 'number') {
          if (part > m.groupCount()) throw usage(`invalid reference \\${part} on s command's RHS`);
          out += m.group(part) ?? '';
        } else out += part;
      }
      last = m.end();
      did = true;
      if (!c.global) break;
    }
  }
  return did ? out + line.slice(last) : null;
}

const sed: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'nErsz', 'e', { '--quiet': 'n', '--silent': 'n', '--regexp-extended': 'E', '--expression': 'e' });
  if (args.some((a) => a === '-i' || a.startsWith('-i') || a === '--in-place')) {
    throw usage('-i (in-place) is not supported', 'Write the result to a new handle: sed ... name > new_name');
  }
  const scripts = o.all('e').length ? o.all('e') : o.rest.length ? [o.rest.shift()!] : [];
  if (!scripts.length) throw usage('no script given', "Usage: sed [-nE] 's/old/new/g' [handle]");
  const cmds = parseSed(scripts.join('\n'), o.has('E') || o.has('r') ? 'ere' : 'bre');
  const ls = lines(input(o.rest, stdin, env));
  const out: string[] = [];
  const auto = !o.has('n');
  const matches = (a: Addr, n: number, l: string) =>
    a.t === 'line' ? n === a.n : a.t === 'last' ? n === ls.length : test(a.re, l);
  const selects = (c: SedCmd, n: number, l: string): boolean => {
    let r: boolean;
    if (!c.a1) r = true;
    else if (!c.a2) r = matches(c.a1, n, l);
    else if (c.active) {
      r = true;
      if (c.a2.t === 'line' ? n >= c.a2.n : matches(c.a2, n, l)) c.active = false;
    } else if (matches(c.a1, n, l)) {
      r = true;
      c.active = !(c.a2.t === 'line' && c.a2.n <= n);
    } else r = false;
    return r !== c.neg;
  };
  outer: for (let idx = 0; idx < ls.length; idx++) {
    let ps = ls[idx];
    const n = idx + 1;
    const appendQ: string[] = [];
    let deleted = false;
    for (const c of cmds) {
      const wasActive = c.active;
      if (!selects(c, n, ps)) continue;
      switch (c.op) {
        case 's': {
          const r = substitute(ps, c);
          if (r !== null) {
            ps = r;
            if (c.print) out.push(ps);
          }
          break;
        }
        case 'y': ps = Array.from(ps, (ch) => c.y!.get(ch) ?? ch).join(''); break;
        case 'd': deleted = true; break;
        case 'p': out.push(ps); break;
        case '=': out.push(String(n)); break;
        case 'a': appendQ.push(c.text!); break;
        case 'i': out.push(c.text!); break;
        case 'c':
          deleted = true;
          if (!c.a2 || !c.active || (wasActive && !c.active)) out.push(c.text!);
          break;
        case 'n':
          if (auto) out.push(ps);
          if (idx + 1 >= ls.length) { out.push(...appendQ); break outer; }
          ps = ls[++idx];
          break;
        case 'q':
          if (auto) out.push(ps);
          out.push(...appendQ);
          break outer;
        case 'Q':
          break outer;
      }
      if (deleted) break;
    }
    if (!deleted && auto) out.push(ps);
    out.push(...appendQ);
  }
  return ok(unlines(out));
};

const jq: Cmd = (args, stdin, env) => {
  const flags: string[] = [];
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--arg' || a === '--argjson') { flags.push(a, args[i + 1], args[i + 2]); i += 2; }
    else if (a.startsWith('-') && a.length > 1) flags.push(...expandFlags([a]));
    else pos.push(a);
  }
  const [program, file, ...more] = pos;
  if (program === undefined) throw usage('no filter given', "Usage: jq [-rc] FILTER [handle]");
  if (more.length) throw usage('only one input handle is supported', 'Reference other handles inside the filter as $name.');
  const nullIn = flags.includes('-n') || flags.includes('--null-input');
  if (file === undefined && stdin === null && !nullIn) {
    throw usage('no input', 'Pass a handle name (jq FILTER name), pipe data in, or use -n.');
  }
  return ok(env.jq(program, flags, file === undefined ? undefined : resolveHandle(env, file), file === undefined && !nullIn ? stdin : null));
};

const sql: Cmd = (args, stdin, env) => {
  let format: 'csv' | 'json' | 'table' = 'csv';
  const pos: string[] = [];
  for (const a of args) {
    if (a === '--csv') format = 'csv';
    else if (a === '--json') format = 'json';
    else if (a === '--table' || a === '-t') format = 'table';
    else pos.push(a);
  }
  if (!pos.length) throw usage('no query given', 'Usage: sql [--csv|--json|--table] "SELECT ..." (piped input is available as the table stdin)');
  return ok(env.sql(pos.join(' '), stdin !== null && stdin !== '' ? stdin : null, format));
};

const echo: Cmd = (args) => {
  let newline = true;
  let escapes = false;
  let i = 0;
  for (; i < args.length && /^-[neE]+$/.test(args[i]); i++) {
    if (args[i].includes('n')) newline = false;
    if (args[i].includes('e')) escapes = true;
  }
  let s = args.slice(i).join(' ');
  if (escapes) s = s.replace(/\\([ntr\\])/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', '\\': '\\' } as any)[c]);
  return ok(s + (newline ? '\n' : ''));
};

const printf: Cmd = (args) => {
  const [fmt, ...rest] = args;
  if (fmt === undefined) throw usage('missing format');
  const unescape = (s: string) => s.replace(/\\([ntr\\"])/g, (_, c) => ({ n: '\n', t: '\t', r: '\r', '\\': '\\', '"': '"' } as any)[c]);
  const f = unescape(fmt);
  const nSpecs = (f.match(/%[-0-9.]*[sdfi]/g) ?? []).length;
  let out = '';
  let k = 0;
  do {
    out += f.replace(/%%|%(-?)(\d*)(?:\.(\d+))?([sdfi])/g, (m, left, width, prec, conv) => {
      if (m === '%%') return '%';
      const arg = rest[k++] ?? '';
      let s = conv === 's' ? arg : conv === 'f' ? (parseFloat(arg) || 0).toFixed(prec ? +prec : 6) : String(Math.trunc(parseFloat(arg) || 0));
      if (conv === 's' && prec) s = s.slice(0, +prec);
      return width ? (left ? s.padEnd(+width) : s.padStart(+width)) : s;
    });
  } while (nSpecs > 0 && k < rest.length);
  return ok(out);
};

const seq: Cmd = (args) => {
  const nums = args.map((a) => {
    const v = Number(a);
    if (!Number.isFinite(v)) throw usage(`invalid number ${JSON.stringify(a)}`);
    return v;
  });
  const [first, step, last] = nums.length === 1 ? [1, 1, nums[0]] : nums.length === 2 ? [nums[0], 1, nums[1]] : nums;
  if (!step) throw usage('increment must not be zero');
  const out: string[] = [];
  for (let v = first; step > 0 ? v <= last : v >= last; v += step) {
    out.push(String(Math.round(v * 1e9) / 1e9));
    if (out.length > 1_000_000) throw usage('too many lines (max 1,000,000)');
  }
  return ok(unlines(out));
};

const nl: Cmd = (args, stdin, env) => {
  const o = getopt(args, '', 'bsw');
  const all = o.val('b') === 'a';
  const sep = o.val('s') ?? '\t';
  const w = int(o.val('w') ?? '6', 'width');
  let n = 0;
  return ok(unlines(lines(input(o.rest, stdin, env)).map((l) => (all || l.trim() !== '' ? `${String(++n).padStart(w)}${sep}${l}` : l))));
};

const tac: Cmd = (args, stdin, env) => ok(unlines(lines(input(args, stdin, env)).reverse()));
const rev: Cmd = (args, stdin, env) => ok(unlines(lines(input(args, stdin, env)).map((l) => Array.from(l).reverse().join(''))));

const column: Cmd = (args, stdin, env) => {
  const o = getopt(args, 't', 'so', { '--table': 't', '--separator': 's', '--output-separator': 'o' });
  const ls = lines(input(o.rest, stdin, env));
  if (!o.has('t')) return ok(unlines(ls));
  const seps = o.val('s');
  const rows = ls.map((l) => (seps ? l.split(new RegExp(`[${seps.replace(/[\]\\^-]/g, '\\$&')}]`)) : l.trim().split(/\s+/)));
  const widths: number[] = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, Array.from(c).length)));
  const osep = o.val('o') ?? '  ';
  return ok(unlines(rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c + ' '.repeat(widths[i] - Array.from(c).length))).join(osep))));
};

const paste: Cmd = (args, stdin, env) => {
  const o = getopt(args, 's', 'd', { '--serial': 's', '--delimiters': 'd' });
  const delims = Array.from((o.val('d') ?? '\t').replace(/\\t/g, '\t').replace(/\\n/g, '\n'));
  const files = inputs(o.rest, stdin, env).map((f) => lines(f.text));
  const join = (cells: string[]) => cells.map((c, i) => (i === 0 ? c : delims[(i - 1) % delims.length] + c)).join('');
  if (o.has('s')) return ok(unlines(files.map(join)));
  const n = Math.max(...files.map((f) => f.length));
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(join(files.map((f) => f[i] ?? '')));
  return ok(unlines(out));
};

const tee: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'a', '', { '--append': 'a' });
  const text = stdin ?? '';
  for (const name of o.rest) {
    const target = stripExt(name);
    env.write(target, (o.has('a') && env.exists(target) ? env.read(target) : '') + text);
  }
  return ok(text);
};

export const COMMANDS: Record<string, Cmd> = {
  cat, head, tail, cut, grep, sort, uniq, wc, tr, sed, jq, sql, echo, printf, seq, nl, tac, rev, column, paste, tee,
  egrep: (a, s, e) => grep(['-E', ...a], s, e),
  fgrep: (a, s, e) => grep(['-F', ...a], s, e),
  ls: (_a, _s, env) => ok(env.list()),
  describe: (args, _s, env) => {
    if (!args.length) throw usage('usage: describe NAME');
    return ok(args.map((a) => env.describe(resolveHandle(env, a))).join('\n'));
  },
  true: () => ok(''),
  false: () => ok('', 1),
};

const NO_PROGRAMS = 'Programs and interpreters cannot run in sandcast. Use sql (aggregation, joins), jq (JSON) or the built-in text commands.';
export const UNSUPPORTED: Record<string, [string, string]> = {
  awk: ['awk is not available', 'Use cut -d/-f for columns, sql for filtering/aggregation, or jq. Piped text is the table stdin in sql, e.g. cat x | sql "select a, sum(b) from stdin group by a".'],
  gawk: ['awk is not available', 'Use cut, sql or jq instead.'],
  mawk: ['awk is not available', 'Use cut, sql or jq instead.'],
  perl: ['not available', NO_PROGRAMS], python: ['not available', NO_PROGRAMS], python3: ['not available', NO_PROGRAMS],
  node: ['not available', NO_PROGRAMS], ruby: ['not available', NO_PROGRAMS], bash: ['not available', NO_PROGRAMS],
  sh: ['not available', NO_PROGRAMS], zsh: ['not available', NO_PROGRAMS], eval: ['not available', NO_PROGRAMS],
  exec: ['not available', NO_PROGRAMS], source: ['not available', NO_PROGRAMS], xargs: ['not available', NO_PROGRAMS],
  find: ['not available', 'There is no filesystem; use ls to list handles.'],
  curl: ['no network access', 'sandcast can only work with data that has been loaded into it.'],
  wget: ['no network access', 'sandcast can only work with data that has been loaded into it.'],
  rm: ['no filesystem', 'Handles are created with `> name`; overwrite a name to replace it.'],
  mv: ['no filesystem', 'Handles are created with `> name`.'], cp: ['no filesystem', 'Use cat a > b.'],
  touch: ['no filesystem', 'Handles are created with `> name`.'], mkdir: ['no filesystem', 'Handles are flat names.'],
  cd: ['no filesystem', 'Handles are flat names.'],
  bc: ['bc is not available', 'Do arithmetic in sql, e.g. sql "select 2*21".'],
  expr: ['expr is not available', 'Do arithmetic in sql, e.g. sql "select 2*21".'],
  shuf: ['shuf is not available', 'Use sql "select * from x using sample 10".'],
  join: ['join is not available', 'Use sql for joins: sql "select * from a join b using (id)".'],
};
