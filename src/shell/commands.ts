// Built-in commands. Each is a pure function of (args, stdin, env) -> (stdout, stderr, status).
// Behaviour follows GNU coreutils / sed / grep and util-linux; test/parity checks this against
// the real tools. Where we don't implement something, we fail loudly rather than diverge.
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
/** How a command was invoked, beyond its arguments. */
export interface CmdContext {
  /** stdin comes from a `< name` redirect (a "regular file"), not a pipe. */
  stdinIsFile?: boolean;
}
type Cmd = (args: string[], stdin: string | null, env: ShellEnv, ctx?: CmdContext) => CmdResult;

const ok = (out: string, code = 0): CmdResult => ({ out, err: '', code });
const usage = (msg: string, hint?: string) => new SandcastError(msg, hint);
const notSupported = (what: string, hint?: string) => usage(`${what} is not supported`, hint);

// ---------------------------------------------------------------- helpers

function lines(text: string): string[] {
  if (text === '') return [];
  const ls = text.split('\n');
  if (ls[ls.length - 1] === '') ls.pop();
  return ls;
}
const unlines = (ls: string[]) => (ls.length ? ls.join('\n') + '\n' : '');
/** Input whose last line has no trailing newline: GNU tools that pass lines through keep it that way. */
const lacksNewline = (text: string) => text !== '' && !text.endsWith('\n');
/** Join lines, leaving off the final newline when the last line is the input's unterminated last line. */
const unlinesLike = (ls: string[], endsWithLastLine: boolean, text: string) =>
  endsWithLastLine && lacksNewline(text) && ls.length ? ls.join('\n') : unlines(ls);

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();
const bytes = (s: string) => utf8.encode(s);

interface Opts {
  flags: Map<string, number>;
  vals: Map<string, string[]>;
  rest: string[];
  has(f: string): boolean;
  val(f: string): string | undefined;
  all(f: string): string[];
  /** Flags in the order given, for last-one-wins options. */
  order: string[];
}

/**
 * GNU-style option parsing: combined short flags (-in), attached or separate values (-n5, -n 5),
 * long options via `long` (mapped to a short key), `--` to end options, permuted positionals.
 */
function getopt(args: string[], bool: string, withArg: string, long: Record<string, string> = {}): Opts {
  const flags = new Map<string, number>();
  const vals = new Map<string, string[]>();
  const rest: string[] = [];
  const order: string[] = [];
  const setVal = (k: string, v: string) => vals.set(k, [...(vals.get(k) ?? []), v]);
  const setFlag = (k: string) => { flags.set(k, (flags.get(k) ?? 0) + 1); order.push(k); };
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
      } else setFlag(key);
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
        setFlag(c);
      }
      continue;
    }
    rest.push(a);
  }
  return {
    flags, vals, rest, order,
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
  if (files.length) return files.map((f) => ({ name: f === '-' ? 'standard input' : f, text: f === '-' ? stdin ?? '' : readHandle(env, f) }));
  return [{ name: 'standard input', text: input([], stdin, env) }];
}

function int(s: string | undefined, what: string): number {
  if (s === undefined || !/^[-+]?\d+$/.test(s)) throw usage(`invalid ${what}: ${JSON.stringify(s)}`);
  return parseInt(s, 10);
}

/** Backslash escapes shared by echo -e, printf and printf %b. */
function unescape(s: string, o: { octal0: boolean; quote?: boolean }): { text: string; stop: boolean } {
  let out = '';
  const simple: Record<string, string> = { '\\': '\\', a: '\x07', b: '\b', e: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
  if (o.quote) simple['"'] = '"';
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\' || i + 1 >= s.length) { out += s[i]; continue; }
    const c = s[i + 1];
    let m: RegExpExecArray | null;
    if (simple[c] !== undefined) { out += simple[c]; i++; }
    else if (c === 'c') return { text: out, stop: true };
    else if ((m = /^x([0-9a-fA-F]{1,2})/.exec(s.slice(i + 1)))) { out += String.fromCharCode(parseInt(m[1], 16)); i += m[0].length; }
    else if ((m = /^u([0-9a-fA-F]{4})/.exec(s.slice(i + 1)))) { out += String.fromCodePoint(parseInt(m[1], 16)); i += m[0].length; }
    else if ((m = (o.octal0 ? /^0([0-7]{0,3})/ : /^([0-7]{1,3})/).exec(s.slice(i + 1)))) {
      out += String.fromCharCode(parseInt(m[1] || '0', 8) & 0xff);
      i += m[0].length;
    } else out += '\\';
  }
  return { text: out, stop: false };
}

/** Convert a POSIX basic regex to extended syntax. */
function breToEre(p: string): string {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '[') {
      const j = bracketClose(p, i);
      out += p.slice(i, j + 1);
      i = j;
    } else if (c === '\\' && i + 1 < p.length) {
      const d = p[++i];
      out += '(){}|+?'.includes(d) ? d : '\\' + d;
    } else if ('(){}|+?'.includes(c)) out += '\\' + c;
    else if (c === '*' && (i === 0 || (i === 1 && p[0] === '^') || out.endsWith('\\(') || out.endsWith('('))) out += '\\*';
    else out += c;
  }
  return out;
}

function bracketClose(p: string, i: number): number {
  let j = i + 1;
  if (p[j] === '^') j++;
  if (p[j] === ']') j++;
  while (j < p.length && p[j] !== ']') j += p.startsWith('[:', j) && p.indexOf(':]', j) > 0 ? p.indexOf(':]', j) + 2 - j : 1;
  return j;
}

/** GNU regex extensions RE2 spells differently: \< \> (word boundaries), \` \' (buffer anchors). */
function gnuExtensions(p: string): string {
  let out = '';
  for (let i = 0; i < p.length; i++) {
    if (p[i] === '[') {
      const j = bracketClose(p, i);
      out += p.slice(i, j + 1);
      i = j;
    } else if (p[i] === '\\' && i + 1 < p.length) {
      const d = p[++i];
      out += d === '<' || d === '>' ? '\\b' : d === '`' ? '\\A' : d === "'" ? '\\z' : '\\' + d;
    } else out += p[i];
  }
  return out;
}

type ReMode = 'bre' | 'ere' | 'fixed';
function reSource(pattern: string, mode: ReMode): string {
  if (mode === 'fixed') return RE2JS.quote(pattern);
  const src = gnuExtensions(mode === 'bre' ? breToEre(pattern) : pattern);
  if (/(^|[^\\])(\\\\)*\\[1-9]/.test(src)) {
    throw usage('backreferences (\\1) are not supported in patterns', 'Regexes use RE2 syntax: no backreferences or lookaround.');
  }
  return src;
}

function compile(src: string, pattern: string, icase = false): RE2JS {
  try {
    return RE2JS.compile(src, icase ? RE2JS.CASE_INSENSITIVE : 0);
  } catch (e) {
    throw usage(`invalid regular expression ${JSON.stringify(pattern)}: ${(e as Error).message}`, 'Regexes use RE2 syntax: no backreferences or lookaround.');
  }
}

function compileRe(pattern: string, mode: ReMode, o: { icase?: boolean; line?: boolean } = {}): RE2JS {
  let src = reSource(pattern, mode);
  if (o.line) src = `^(?:${src})$`;
  return compile(src, pattern, o.icase);
}

const test = (re: RE2JS, s: string) => re.matcher(s).find();
const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);

/**
 * Successive matches in a line, GNU style: an empty match right after the previous match is
 * skipped, and with `word` a match must not touch a word character on either side.
 */
function* matches(re: RE2JS, line: string, word = false): Generator<{ start: number; end: number; m: ReturnType<RE2JS['matcher']> }> {
  const m = re.matcher(line);
  let pos = 0;
  let prevEnd = -1;
  while (pos <= line.length && m.find(pos)) {
    const start = m.start();
    const end = m.end();
    if (start === end && start === prevEnd) { pos = start + 1; continue; }
    if (word && (isWordChar(line[start - 1]) || isWordChar(line[end]) || start === end)) { pos = start + 1; continue; }
    yield { start, end, m };
    prevEnd = end;
    pos = end > start ? end : end + 1;
  }
}

// ---------------------------------------------------------------- commands

const cat: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'n', '', { '--number': 'n' });
  const files = inputs(o.rest, stdin, env);
  if (!o.has('n')) return ok(files.map((f) => f.text).join(''));
  // GNU cat -n numbers across files and treats an unterminated last line as continuing.
  const text = files.map((f) => f.text).join('');
  return ok(unlinesLike(lines(text).map((l, i) => `${String(i + 1).padStart(6)}\t${l}`), true, text));
};

/** Rewrite the obsolete leading `-5` as `-n 5` for head/tail. */
const numShorthand = (args: string[]) => (args.length && /^-\d+$/.test(args[0]) ? ['-n', args[0].slice(1), ...args.slice(1)] : args);

function headTail(which: 'head' | 'tail'): Cmd {
  return (args, stdin, env) => {
    const o = getopt(numShorthand(args), 'qv', 'nc', { '--lines': 'n', '--bytes': 'c', '--quiet': 'q', '--silent': 'q', '--verbose': 'v' });
    const files = inputs(o.rest, stdin, env);
    const lastHdr = o.order.filter((f) => f === 'q' || f === 'v').at(-1);
    const headers = lastHdr === 'v' || (files.length > 1 && lastHdr !== 'q');
    // -n and -c: the last one given wins
    const lastUnit = [...numShorthand(args)].reverse().find((a) => /^-(n|c)|^--(lines|bytes)/.test(a));
    const byBytes = o.vals.has('c') && !!lastUnit && /^-c|^--bytes/.test(lastUnit);
    return ok(files.map(({ name, text }, k) => {
      const hdr = headers ? `${k ? '\n' : ''}==> ${name} <==\n` : '';
      if (byBytes) {
        const spec = o.val('c')!;
        const b = bytes(text);
        let sel: Uint8Array;
        if (which === 'head') {
          const n = int(spec, 'byte count');
          sel = n >= 0 ? b.slice(0, n) : b.slice(0, Math.max(0, b.length + n));
        } else if (spec.startsWith('+')) sel = b.slice(Math.max(0, int(spec.slice(1), 'byte count') - 1));
        else {
          const n = Math.abs(int(spec, 'byte count'));
          sel = n === 0 ? new Uint8Array() : b.slice(-n);
        }
        return hdr + fromUtf8.decode(sel);
      }
      const spec = o.val('n') ?? '10';
      const ls = lines(text);
      let sel: string[];
      if (which === 'head') {
        const n = int(spec, 'line count');
        sel = n >= 0 ? ls.slice(0, n) : ls.slice(0, Math.max(0, ls.length + n));
      } else if (spec.startsWith('+')) sel = ls.slice(Math.max(0, int(spec.slice(1), 'line count') - 1));
      else {
        const n = Math.abs(int(spec, 'line count'));
        sel = n === 0 ? [] : ls.slice(-n);
      }
      const includesLast = sel.length > 0 && (which === 'tail' || sel.length === ls.length);
      return hdr + unlinesLike(sel, includesLast, text);
    }).join(''));
  };
}
const head = headTail('head');
const tail = headTail('tail');

/** A cut list as sorted ranges, with overlapping (not merely adjacent) ranges merged, as GNU does. */
function parseList(spec: string): [number, number][] {
  const ranges = spec.split(',').map((part) => {
    const m = /^(\d*)(-?)(\d*)$/.exec(part);
    if (!m || (!m[1] && !m[3])) throw usage(`invalid list ${JSON.stringify(spec)}`, 'Use forms like 1,3 or 2-4 or 3- (1-based).');
    const lo = m[1] ? +m[1] : 1;
    const hi = m[2] ? (m[3] ? +m[3] : Infinity) : lo;
    if (lo < 1) throw usage('fields and positions are numbered from 1');
    if (hi < lo) throw usage('invalid decreasing range');
    return [lo, hi] as [number, number];
  }).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

function complementRanges(rs: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let next = 1;
  for (const [lo, hi] of rs) {
    if (lo > next) out.push([next, lo - 1]);
    next = hi + 1;
  }
  if (next !== Infinity) out.push([next, Infinity]);
  return out;
}

const cut: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'sn', 'dfcb', {
    '--delimiter': 'd', '--fields': 'f', '--characters': 'c', '--bytes': 'b',
    '--only-delimited': 's', '--complement': 'complement', '--output-delimiter': '=od',
  });
  const text = input(o.rest, stdin, env);
  const listSpec = o.val('f') ?? o.val('c') ?? o.val('b');
  if (!listSpec) throw usage('you must specify a list of fields (-f) or characters (-c)', 'e.g. cut -d, -f1,3 orders');
  let ranges = parseList(listSpec);
  if (o.has('complement')) ranges = complementRanges(ranges);
  const inList = (i: number) => ranges.some(([lo, hi]) => i >= lo && i <= hi);
  if (o.val('f') !== undefined) {
    const d = o.val('d') ?? '\t';
    if (Array.from(d).length !== 1) throw usage('the delimiter must be a single character', `Got ${JSON.stringify(d)}. For tabs use -d $'\\t'. For quoted CSV, use sql instead.`);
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
  // -c counts characters; -b counts bytes (a cut through a multibyte character yields U+FFFD).
  const od = o.val('od');
  const units = o.val('b') !== undefined
    ? (l: string) => Array.from(bytes(l), (b) => new Uint8Array([b]))
    : (l: string) => Array.from(l);
  const join = o.val('b') !== undefined
    ? (parts: Uint8Array[]) => fromUtf8.decode(Uint8Array.from(parts.flatMap((p) => Array.from(p))))
    : (parts: string[]) => parts.join('');
  return ok(unlines(lines(text).map((l) => {
    const u = units(l) as never[];
    const segs = ranges.map(([lo, hi]) => (join as (p: never[]) => string)(u.slice(lo - 1, hi === Infinity ? undefined : hi))).filter((s, k) => s !== '' || k === 0);
    return od === undefined ? segs.join('') : segs.filter((s) => s !== '').join(od);
  })));
};

const grep: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'ivcnoEFGwxlLhHqsPr', 'meABCf', {
    '--ignore-case': 'i', '--invert-match': 'v', '--count': 'c', '--line-number': 'n', '--only-matching': 'o',
    '--extended-regexp': 'E', '--fixed-strings': 'F', '--basic-regexp': 'G', '--perl-regexp': 'P', '--word-regexp': 'w', '--line-regexp': 'x',
    '--files-with-matches': 'l', '--files-without-match': 'L', '--no-filename': 'h', '--with-filename': 'H', '--quiet': 'q', '--silent': 'q',
    '--no-messages': 's', '--max-count': 'm', '--regexp': 'e', '--after-context': 'A', '--before-context': 'B', '--context': 'C',
  });
  if (o.has('f')) throw notSupported('-f (patterns from file)', 'Pass patterns with -e PATTERN (repeatable).');
  const pats = o.all('e').length ? o.all('e') : o.rest.length ? [o.rest.shift()!] : [];
  if (!pats.length) throw usage('no pattern given', 'Usage: grep [-ivcnoEFwx] PATTERN [handle...]');
  const mode: ReMode = o.has('F') ? 'fixed' : o.has('E') || o.has('P') ? 'ere' : 'bre';
  // All patterns become one alternation, so -o reports matches in line order as GNU does.
  const list = pats.flatMap((p) => p.split('\n'));
  const src = list.map((p) => `(?:${reSource(p, mode)})`).join('|');
  const re = compile(o.has('x') ? `^(?:${src})$` : src, list.join('\n'), o.has('i'));
  const word = o.has('w');
  const hit = (l: string) => !matches(re, l, word).next().done;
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
      if (hit(ls[i]) !== invert) selected.push(i);
    }
    if (selected.length) any = true;
    if (o.has('q')) continue;
    if (o.has('l')) { if (selected.length) out.push(name); continue; }
    if (o.has('L')) { if (!selected.length) out.push(name); continue; }
    if (o.has('c')) { out.push((showName ? name + ':' : '') + selected.length); continue; }
    if (o.has('o')) {
      if (invert) continue;
      for (const i of selected) {
        for (const { start, end } of matches(re, ls[i], word)) if (end > start) out.push(prefix(i, ':') + ls[i].slice(start, end));
      }
      continue;
    }
    if (!after && !before) {
      for (const i of selected) out.push(prefix(i, ':') + ls[i]);
      continue;
    }
    const sel = new Set(selected);
    const lastSelected = selected.at(-1) ?? -1;
    let lastPrinted = -1;
    let lastSel = -Infinity;
    let k = 0;
    for (let i = 0; i < ls.length; i++) {
      if (sel.has(i)) lastSel = i;
      while (k < selected.length && selected[k] < i) k++;
      const nextSel = selected[k];
      const inCtx = sel.has(i) || i - lastSel <= after || (nextSel !== undefined && nextSel - i <= before);
      if (!inCtx) continue;
      if (lastPrinted >= 0 && i > lastPrinted + 1) out.push('--');
      out.push(prefix(i, sel.has(i) ? ':' : '-') + ls[i]);
      lastPrinted = i;
      if (i >= lastSelected + after && selected.length >= max) break;
    }
  }
  const status = o.has('L') ? (out.length ? 0 : 1) : any ? 0 : 1;
  return ok(unlines(out), status);
};

// --- sort

interface KeyDef { start: number; startChar: number; end: number; endChar: number; startOpts: string; endOpts: string }

function parseKey(k: string): KeyDef {
  const m = /^(\d+)(?:\.(\d+))?([bdfghiMnrRV]*)(?:,(\d+)(?:\.(\d+))?([bdfghiMnrRV]*))?$/.exec(k);
  if (!m) throw usage(`invalid key ${JSON.stringify(k)}`, 'Use -k N or -k N,M with optional type letters, e.g. -k2,2n.');
  if (+m[1] < 1) throw usage('fields are numbered from 1');
  return {
    start: +m[1], startChar: m[2] ? +m[2] : 1,
    end: m[4] ? +m[4] : Infinity, endChar: m[5] ? +m[5] : 0,
    startOpts: m[3] ?? '', endOpts: m[6] ?? '',
  };
}

const isBlank = (c: string | undefined) => c === ' ' || c === '\t';

/** Where field f (1-based) begins. Without -t a field includes its leading blanks, as in GNU sort. */
function fieldStart(line: string, f: number, t: string | undefined): number {
  let pos = 0;
  for (let k = 1; k < f; k++) {
    if (t !== undefined) {
      const idx = line.indexOf(t, pos);
      if (idx < 0) return line.length;
      pos = idx + 1;
    } else {
      while (pos < line.length && isBlank(line[pos])) pos++;
      while (pos < line.length && !isBlank(line[pos])) pos++;
    }
  }
  return pos;
}

function fieldEnd(line: string, f: number, t: string | undefined): number {
  let pos = fieldStart(line, f, t);
  if (t !== undefined) {
    const idx = line.indexOf(t, pos);
    return idx < 0 ? line.length : idx;
  }
  while (pos < line.length && isBlank(line[pos])) pos++;
  while (pos < line.length && !isBlank(line[pos])) pos++;
  return pos;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** GNU -n: blanks, optional '-', digits, optional fraction. No '+', exponent or thousands separator. */
function numericKey(s: string): number {
  const m = /^[ \t]*(-?)(\d*)(?:\.(\d*))?/.exec(s)!;
  if (!m[2] && !m[3]) return 0;
  return parseFloat(`${m[1]}${m[2] || '0'}.${m[3] || '0'}`) || 0;
}

/** GNU -g, via strtold: [class, value] where non-numbers < NaN < numbers. */
function generalKey(s: string): [number, number] {
  const m = /^\s*([-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|inf(?:inity)?|nan|0x[0-9a-f]+(?:\.[0-9a-f]*)?(?:p[-+]?\d+)?))/i.exec(s);
  if (!m) return [0, 0];
  const t = m[1].toLowerCase().replace(/^\+/, '');
  const v = /nan/.test(t) ? NaN : /inf/.test(t) ? (t.startsWith('-') ? -Infinity : Infinity) : /0x/.test(t) ? parseHexFloat(t) : parseFloat(t);
  return Number.isNaN(v) ? [1, 0] : [2, v];
}

function parseHexFloat(t: string): number {
  const m = /^(-?)0x([0-9a-f]*)(?:\.([0-9a-f]*))?(?:p([-+]?\d+))?$/.exec(t);
  if (!m) return NaN;
  const frac = m[3] ?? '';
  const mant = parseInt((m[2] || '0') + frac, 16) / 16 ** frac.length;
  return (m[1] ? -1 : 1) * mant * 2 ** +(m[4] ?? 0);
}

/** GNU -h: sign, then SI suffix, then value. */
function humanKey(s: string): number {
  const m = /^[ \t]*(-?)(\d*\.?\d*)([KMGTPEZYRQk]?)/.exec(s)!;
  const v = parseFloat(m[2]);
  if (!m[2] || !v) return 0;
  const rank = m[3] ? 'KMGTPEZYRQ'.indexOf(m[3].toUpperCase()) + 1 : 0;
  return (m[1] ? -1 : 1) * (rank * 1e15 + v);
}

/** Debian-style version comparison (GNU filevercmp, without the suffix rules). */
function verrevcmp(a: string, b: string): number {
  const order = (c: string | undefined) => (c === undefined ? 0 : /\d/.test(c) ? 0 : /[a-zA-Z]/.test(c) ? c.charCodeAt(0) : c === '~' ? -1 : c.charCodeAt(0) + 256);
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    let first = 0;
    while ((i < a.length && !/\d/.test(a[i])) || (j < b.length && !/\d/.test(b[j]))) {
      const ac = order(a[i]);
      const bc = order(b[j]);
      if (ac !== bc) return ac - bc;
      i++;
      j++;
    }
    while (a[i] === '0') i++;
    while (b[j] === '0') j++;
    while (/\d/.test(a[i] ?? '') && /\d/.test(b[j] ?? '')) {
      if (!first) first = a.charCodeAt(i) - b.charCodeAt(j);
      i++;
      j++;
    }
    if (/\d/.test(a[i] ?? '')) return 1;
    if (/\d/.test(b[j] ?? '')) return -1;
    if (first) return first;
  }
  return 0;
}

function filevercmp(a: string, b: string): number {
  if (a === b) return 0;
  const r = verrevcmp(a, b);
  return r || (a < b ? -1 : 1);
}

const cmpStr = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);

const sort: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'nrufbghVsdiMcCR', 'tko', {
    '--numeric-sort': 'n', '--reverse': 'r', '--unique': 'u', '--ignore-case': 'f', '--human-numeric-sort': 'h',
    '--general-numeric-sort': 'g', '--version-sort': 'V', '--stable': 's', '--field-separator': 't', '--key': 'k',
    '--dictionary-order': 'd', '--ignore-nonprinting': 'i', '--month-sort': 'M', '--ignore-leading-blanks': 'b',
    '--random-sort': 'R', '--check': 'c', '--output': 'o',
  });
  if (o.vals.has('o')) throw notSupported('-o', 'Redirect instead: sort ... > name');
  if (o.has('R') || /R/.test(o.all('k').join(''))) throw notSupported('-R (random sort)', 'For a random sample use sql: sql "select * from x using sample 10".');
  const t = o.val('t');
  if (t !== undefined && Array.from(t).length !== 1) throw usage('the field separator must be a single character');
  const ORDERING = /[dfghiMnrV]/;
  const globalOpts = [...o.flags.keys()].join('');
  const keys = o.all('k').map(parseKey);
  const specs = (keys.length ? keys : [null]).map((k) => {
    const own = k ? k.startOpts + k.endOpts : '';
    // As in GNU sort, a key with any options of its own ignores the global ones.
    const opts = own || globalOpts;
    const pick = (m: string) => [...'hgnMV'].find((x) => opts.includes(x) && m.includes(x));
    return {
      k,
      mode: (pick('hgnMV') ?? 's') as 'h' | 'g' | 'n' | 'M' | 'V' | 's',
      rev: opts.includes('r') ? -1 : 1,
      fold: opts.includes('f'),
      dict: opts.includes('d'),
      print: opts.includes('i'),
      startB: k ? (own ? k.startOpts.includes('b') : globalOpts.includes('b')) : globalOpts.includes('b'),
      endB: k ? (own ? k.endOpts.includes('b') : globalOpts.includes('b')) : false,
      hasOrdering: ORDERING.test(opts),
    };
  });
  const keyText = (line: string, s: (typeof specs)[number]): string => {
    const k = s.k;
    if (!k) return s.startB ? line.replace(/^[ \t]+/, '') : line;
    let a = fieldStart(line, k.start, t);
    if (s.startB) while (a < line.length && isBlank(line[a])) a++;
    a = Math.min(line.length, a + k.startChar - 1);
    let b: number;
    if (k.end === Infinity) b = line.length;
    else if (k.endChar === 0) b = fieldEnd(line, k.end, t);
    else {
      b = fieldStart(line, k.end, t);
      if (s.endB) while (b < line.length && isBlank(line[b])) b++;
      b = Math.min(line.length, b + k.endChar);
    }
    return b > a ? line.slice(a, b) : '';
  };
  // Decorate each line once with its sort keys so comparisons don't re-split lines.
  type K = string | number | [number, number];
  type Dec = { line: string; keys: K[] };
  const decorate = (line: string): Dec => ({
    line,
    keys: specs.map((s) => {
      let v = keyText(line, s);
      if (s.mode === 'n') return numericKey(v);
      if (s.mode === 'g') return generalKey(v);
      if (s.mode === 'h') return humanKey(v);
      if (s.mode === 'M') return MONTHS.indexOf(v.replace(/^[ \t]+/, '').slice(0, 3).toUpperCase()) + 1;
      if (s.dict) v = v.replace(/[^A-Za-z0-9 \t]/g, '');
      else if (s.print) v = v.replace(/[^\x20-\x7e]/g, '');
      if (s.fold) v = v.toUpperCase();
      return v;
    }),
  });
  const keyCmp = (a: Dec, b: Dec): number => {
    for (let i = 0; i < specs.length; i++) {
      const x = a.keys[i];
      const y = b.keys[i];
      let r: number;
      if (specs[i].mode === 'V') r = filevercmp(x as string, y as string);
      else if (Array.isArray(x)) {
        const yy = y as [number, number];
        r = x[0] - yy[0] || (x[1] < yy[1] ? -1 : x[1] > yy[1] ? 1 : 0);
      } else r = x < y ? -1 : x > y ? 1 : 0;
      if (r) return r * specs[i].rev;
    }
    return 0;
  };
  const lastResort = !o.has('s') && !o.has('u');
  const reverse = o.has('r') ? -1 : 1;
  const full = (a: Dec, b: Dec) => keyCmp(a, b) || (lastResort ? cmpStr(a.line, b.line) * reverse : 0);
  const files = inputs(o.rest, stdin, env);
  if (o.has('c') || o.has('C')) {
    const f = files[0];
    const ds = lines(f.text).map(decorate);
    for (let i = 1; i < ds.length; i++) {
      const r = o.has('u') ? keyCmp(ds[i - 1], ds[i]) : full(ds[i - 1], ds[i]);
      if (r > 0 || (o.has('u') && r === 0)) {
        return { out: '', err: o.has('C') ? '' : `sort: ${f.name === 'standard input' ? '-' : f.name}:${i + 1}: disorder: ${ds[i].line}`, code: 1 };
      }
    }
    return ok('');
  }
  let ds = lines(files.map((f) => (lacksNewline(f.text) ? f.text + '\n' : f.text)).join('')).map(decorate).sort(full);
  if (o.has('u')) ds = ds.filter((d, i) => i === 0 || keyCmp(ds[i - 1], d) !== 0);
  return ok(unlines(ds.map((d) => d.line)));
};

const uniq: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'cdui', 'fs', {
    '--count': 'c', '--repeated': 'd', '--unique': 'u', '--ignore-case': 'i', '--skip-fields': 'f', '--skip-chars': 's',
  });
  const skipF = int(o.val('f') ?? '0', 'field count');
  const skipC = int(o.val('s') ?? '0', 'char count');
  const keyOf = (l: string) => {
    let s = l;
    for (let k = 0; k < skipF; k++) s = s.replace(/^[ \t]*[^ \t]*/, '');
    if (skipC) s = Array.from(s).slice(skipC).join('');
    return o.has('i') ? s.toLowerCase() : s;
  };
  const groups: [string, number][] = [];
  for (const l of lines(input(o.rest.slice(0, 1), stdin, env))) {
    const g = groups[groups.length - 1];
    if (g && keyOf(g[0]) === keyOf(l)) g[1]++;
    else groups.push([l, 1]);
  }
  if (o.rest.length > 1) throw notSupported('an output file operand', 'Redirect instead: uniq name > out');
  const out = groups
    .filter(([, n]) => (o.has('d') ? n > 1 : o.has('u') ? n === 1 : true))
    .map(([l, n]) => (o.has('c') ? `${String(n).padStart(7)} ${l}` : l));
  return ok(unlines(out));
};

const wc: Cmd = (args, stdin, env, ctx) => {
  const o = getopt(args, 'lwcmL', '', { '--lines': 'l', '--words': 'w', '--bytes': 'c', '--chars': 'm', '--max-line-length': 'L' });
  const sel = ['l', 'w', 'm', 'c', 'L'].filter((f) => o.has(f));
  const which = sel.length ? sel : ['l', 'w', 'c'];
  const files = inputs(o.rest, stdin, env);
  const counts = (text: string): Record<string, number> => ({
    l: (text.match(/\n/g) ?? []).length,
    w: (text.match(/[^\s]+/g) ?? []).length,
    m: Array.from(text).length,
    c: bytes(text).length,
    L: Math.max(0, ...text.split('\n').map((l) => Array.from(l.replace(/\t/g, '        ')).length)),
  });
  // GNU's column width: unpadded for one count of one input; 7 when reading a pipe; otherwise
  // wide enough for the total size of the (regular) files.
  const fromStdin = (!o.rest.length || o.rest.includes('-')) && !ctx?.stdinIsFile;
  const width = which.length === 1 && files.length === 1 ? 1
    : fromStdin ? 7
    : String(files.reduce((n, f) => n + bytes(f.text).length, 0)).length;
  const fmt = (c: Record<string, number>, name?: string) =>
    which.map((f) => String(c[f]).padStart(width)).join(' ') + (name !== undefined ? ` ${name}` : '');
  const out: string[] = [];
  const total: Record<string, number> = { l: 0, w: 0, m: 0, c: 0, L: 0 };
  for (const f of files) {
    const c = counts(f.text);
    for (const k in total) total[k] = k === 'L' ? Math.max(total[k], c[k]) : total[k] + c[k];
    out.push(fmt(c, o.rest.length ? (f.name === 'standard input' ? '-' : f.name) : undefined));
  }
  if (files.length > 1) out.push(fmt(total, 'total'));
  return ok(unlines(out));
};

const CLASSES: Record<string, string> = {
  alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z',
  space: ' \t\n\r\f\v', blank: ' \t', punct: '!-/:-@[-`{-~', xdigit: '0-9A-Fa-f',
  cntrl: '\x00-\x1f\x7f', print: ' -~', graph: '!-~',
};
function expandSet(s: string): string[] {
  if (/\[.\*\d*\]/.test(s)) throw notSupported('the [c*n] repeat construct', 'Write the characters out, or rely on tr padding SET2 with its last character.');
  if (/\[=.=\]/.test(s)) throw notSupported('[=c=] equivalence classes');
  // Classes and escapes become placeholders first, so their characters aren't re-read as ranges.
  const units: { c: string; lit: boolean }[] = [];
  for (let i = 0; i < s.length; i++) {
    const cls = /^\[:(\w+):\]/.exec(s.slice(i));
    if (cls) {
      if (!CLASSES[cls[1]]) throw usage(`unknown class ${cls[0]}`);
      units.push({ c: `\0class:${cls[1]}`, lit: false });
      i += cls[0].length - 1;
    } else if (s[i] === '\\' && i + 1 < s.length) {
      const m = /^[0-7]{1,3}/.exec(s.slice(i + 1));
      if (m) { units.push({ c: String.fromCharCode(parseInt(m[0], 8)), lit: true }); i += m[0].length; continue; }
      const c = s[++i];
      units.push({ c: ({ n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' } as Record<string, string>)[c] ?? c, lit: true });
    } else {
      const cp = s.codePointAt(i)!;
      const ch = String.fromCodePoint(cp);
      units.push({ c: ch, lit: false });
      i += ch.length - 1;
    }
  }
  const range = (a: string, b: string) => {
    const out: string[] = [];
    for (let c = a.codePointAt(0)!; c <= b.codePointAt(0)!; c++) out.push(String.fromCodePoint(c));
    return out;
  };
  const chars: string[] = [];
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.c.startsWith('\0class:')) {
      const spec = CLASSES[u.c.slice(7)];
      for (let j = 0; j < spec.length; j++) {
        if (spec[j + 1] === '-' && j + 2 < spec.length) { chars.push(...range(spec[j], spec[j + 2])); j += 2; }
        else chars.push(spec[j]);
      }
    } else if (units[i + 1]?.c === '-' && !units[i + 1].lit && i + 2 < units.length && !units[i + 2].c.startsWith('\0class:')) {
      chars.push(...range(u.c, units[i + 2].c));
      i += 2;
    } else chars.push(u.c);
  }
  return chars;
}

const tr: Cmd = (args, stdin) => {
  const o = getopt(args, 'dscCt', '', { '--delete': 'd', '--squeeze-repeats': 's', '--complement': 'c', '--truncate-set1': 't' });
  if (stdin === null) throw usage('tr reads only from stdin', 'e.g. cat notes | tr a-z A-Z');
  const [s1, s2, extra] = o.rest;
  if (s1 === undefined) throw usage('missing operand');
  if (extra !== undefined) throw usage(`extra operand ${JSON.stringify(extra)}`, 'tr reads only from stdin, e.g. cat notes | tr a-z A-Z');
  const complement = o.has('c') || o.has('C');
  const del = o.has('d');
  const squeeze = o.has('s');
  let a = expandSet(s1);
  const b = s2 !== undefined ? expandSet(s2) : undefined;
  if (!del && !squeeze && b === undefined) throw usage('missing second set', 'Usage: tr SET1 SET2, tr -d SET1, tr -s SET1');
  if (del && !squeeze && b !== undefined) throw usage(`extra operand ${JSON.stringify(s2)}`, 'Only one set may be given when deleting without squeezing.');
  const set1 = new Set(a);
  const inSet1 = (ch: string) => set1.has(ch) !== complement;
  let chars = Array.from(stdin);
  if (del) chars = chars.filter((ch) => !inSet1(ch));
  else if (b !== undefined) {
    if (!b.length) throw usage('when not truncating set1, string2 must be non-empty');
    if (complement) {
      if (new Set(b).size > 1) throw notSupported('-c with a multi-character SET2', 'Use a single replacement character, e.g. tr -c "a-z" _');
      chars = chars.map((ch) => (inSet1(ch) ? b[0] : ch));
    } else {
      if (o.has('t')) a = a.slice(0, b.length);
      const map = new Map<string, string>();
      a.forEach((ch, i) => map.set(ch, b[Math.min(i, b.length - 1)]));
      chars = chars.map((ch) => map.get(ch) ?? ch);
    }
  }
  if (squeeze) {
    const sq = b !== undefined ? new Set(b) : null;
    const inSq = (ch: string) => (sq ? sq.has(ch) : inSet1(ch));
    chars = chars.filter((ch, i) => !(i > 0 && ch === chars[i - 1] && inSq(ch)));
  }
  return ok(chars.join(''));
};

// --- sed

type Addr =
  | { t: 'line'; n: number }
  | { t: 'last' }
  | { t: 're'; re: RE2JS }
  | { t: 'step'; first: number; step: number }
  | { t: 'plus'; n: number }
  | { t: 'mult'; n: number };
type ReplPart = string | number | { case: 'U' | 'L' | 'u' | 'l' | 'E' };
interface SedCmd {
  a1?: Addr;
  a2?: Addr;
  neg: boolean;
  op: string;
  re?: RE2JS;
  repl?: ReplPart[];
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
  let lastRe: RE2JS | undefined;
  const ws = () => { while (i < script.length && /[ \t]/.test(script[i])) i++; };
  const delimited = (d: string): string => {
    let s = '';
    while (i < script.length && script[i] !== d) {
      if (script[i] === '\\' && script[i + 1] === d) { s += d === '/' || !/[.*[\]^$\\+?(){}|]/.test(d) ? d : '\\' + d; i += 2; }
      else if (script[i] === '\\' && script[i + 1] === 'n') { s += '\\n'; i += 2; }
      else if (script[i] === '\\' && i + 1 < script.length) { s += script[i] + script[i + 1]; i += 2; }
      else if (script[i] === '[' && d !== '[') {
        const j = bracketClose(script, i);
        s += script.slice(i, j + 1);
        i = j + 1;
      } else s += script[i++];
    }
    if (script[i] !== d) throw usage(`unterminated expression in ${JSON.stringify(script)}`);
    i++;
    return s;
  };
  const regex = (pat: string, icase: boolean): RE2JS => {
    if (pat === '') {
      if (!lastRe) throw usage('no previous regular expression');
      return lastRe;
    }
    return (lastRe = compileRe(pat, mode, { icase }));
  };
  const num = () => {
    const m = /^\d+/.exec(script.slice(i));
    if (!m) return undefined;
    i += m[0].length;
    return +m[0];
  };
  const addr = (second: boolean): Addr | undefined => {
    if (/\d/.test(script[i] ?? '')) {
      const n = num()!;
      if (script[i] === '~' && !second) {
        i++;
        return { t: 'step', first: n, step: num() ?? 0 };
      }
      return { t: 'line', n };
    }
    if (second && (script[i] === '+' || script[i] === '~')) {
      const t = script[i++] === '+' ? 'plus' : 'mult';
      const n = num();
      if (n === undefined) throw usage('expected a number after + or ~ in an address');
      return { t, n };
    }
    if (script[i] === '$') { i++; return { t: 'last' }; }
    if (script[i] === '/' || script[i] === '\\') {
      const d = script[i] === '\\' ? script[++i] : '/';
      i++;
      const pat = delimited(d);
      const icase = script[i] === 'I' ? (i++, true) : false;
      return { t: 're', re: regex(pat, icase) };
    }
    return undefined;
  };
  while (i < script.length) {
    ws();
    if (script[i] === ';' || script[i] === '\n') { i++; continue; }
    if (i >= script.length) break;
    const c: SedCmd = { neg: false, op: '' };
    c.a1 = addr(false);
    if (c.a1 && script[i] === ',') { i++; ws(); c.a2 = addr(true); if (!c.a2) throw usage('unexpected `,\''); }
    if (c.a1?.t === 'line' && c.a1.n === 0) {
      if (c.a2?.t !== 're') throw usage('invalid usage of line address 0');
      c.active = true; // 0,/re/: the range is already open, so /re/ can end it on line 1
    }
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
        if (script[i] && /[wWemM]/.test(script[i])) throw notSupported(`the s///${script[i]} flag`);
        c.re = regex(pat, /[iI]/.test(flags));
        c.global = flags.includes('g');
        c.print = flags.includes('p');
        c.nth = /\d+/.test(flags) ? +/\d+/.exec(flags)![0] : 1;
        if (c.nth < 1) throw usage("number option to `s' command may not be zero");
        c.repl = [];
        let lit = '';
        for (let j = 0; j < rep.length; j++) {
          const ch = rep[j];
          if (ch === '\\' && j + 1 < rep.length) {
            const n = rep[++j];
            if (/\d/.test(n)) { c.repl.push(lit, +n); lit = ''; }
            else if ('ULulE'.includes(n)) { c.repl.push(lit, { case: n as 'U' }); lit = ''; }
            else lit += ({ n: '\n', t: '\t', a: '\x07', f: '\f', v: '\v', r: '\r' } as Record<string, string>)[n] ?? n;
          } else if (ch === '&') { c.repl.push(lit, 0); lit = ''; }
          else lit += ch;
        }
        c.repl.push(lit);
        break;
      }
      case 'y': {
        const d = script[i++];
        const un = (s: string) => Array.from(s.replace(/\\(.)/g, (_, x) => ({ n: '\n', t: '\t', '\\': '\\' } as Record<string, string>)[x] ?? x));
        const a = un(delimited(d));
        const b = un(delimited(d));
        if (a.length !== b.length) throw usage("strings for `y' command are different lengths");
        c.y = new Map(a.map((ch, k) => [ch, b[k]]));
        break;
      }
      case 'a': case 'i': case 'c': {
        ws();
        if (script[i] === '\\') {
          i++;
          if (script[i] === '\n') i++;
          else ws();
        }
        let text = '';
        while (i < script.length && script[i] !== '\n') {
          if (script[i] === '\\' && script[i + 1] === '\n') { text += '\n'; i += 2; continue; }
          if (script[i] === '\\' && i + 1 < script.length) { text += script[i + 1]; i += 2; continue; }
          text += script[i++];
        }
        c.text = text;
        break;
      }
      case 'd': case 'p': case 'q': case 'Q': case '=': case 'n':
        ws();
        if (c.op === 'q' || c.op === 'Q') {
          if (/\d/.test(script[i] ?? '')) throw notSupported(`exit codes for ${c.op}`);
        }
        if (i < script.length && !/[;\n}#]/.test(script[i])) throw usage(`extra characters after command`);
        break;
      case '{': case '}':
        throw notSupported('sed blocks { }', 'Split into several -e expressions, or use grep/sql.');
      default:
        throw notSupported(`sed command ${JSON.stringify(c.op)}`, 'Supported: s y d p q Q = a i c n, with line, $, /re/, first~step and range (incl. addr,+N) addresses.');
    }
    cmds.push(c);
  }
  return cmds;
}

function applyCase(s: string, state: { mode?: 'U' | 'L'; once?: 'u' | 'l' }): string {
  if (!s) return s;
  const conv = (x: string, m: string | undefined) => (m === 'U' || m === 'u' ? x.toUpperCase() : m === 'L' || m === 'l' ? x.toLowerCase() : x);
  let out = s;
  if (state.mode) out = conv(out, state.mode);
  if (state.once) {
    const first = String.fromCodePoint(out.codePointAt(0)!);
    out = conv(first, state.once) + out.slice(first.length);
    state.once = undefined;
  }
  return out;
}

function substitute(line: string, c: SedCmd): string | null {
  let out = '';
  let last = 0;
  let count = 0;
  let did = false;
  for (const { start, end, m } of matches(c.re!, line)) {
    count++;
    if (count < c.nth! || (!c.global && count !== c.nth)) continue;
    out += line.slice(last, start);
    const state: { mode?: 'U' | 'L'; once?: 'u' | 'l' } = {};
    for (const part of c.repl!) {
      if (typeof part === 'number') {
        if (part > m.groupCount()) throw usage(`invalid reference \\${part} on \`s' command's RHS`);
        out += applyCase(m.group(part) ?? '', state);
      } else if (typeof part === 'string') out += applyCase(part, state);
      else if (part.case === 'U' || part.case === 'L') { state.mode = part.case; state.once = undefined; }
      else if (part.case === 'E') { state.mode = undefined; state.once = undefined; }
      else state.once = part.case;
    }
    last = end;
    did = true;
    if (!c.global) break;
  }
  return did ? out + line.slice(last) : null;
}

const sed: Cmd = (args, stdin, env) => {
  if (args.some((a) => a === '-i' || /^-[^-]*i/.test(a) || a.startsWith('--in-place'))) {
    throw notSupported('-i (in-place)', 'Write the result to a new handle: sed ... name > new_name');
  }
  const o = getopt(args, 'nEr', 'e', { '--quiet': 'n', '--silent': 'n', '--regexp-extended': 'E', '--expression': 'e' });
  const scripts = o.all('e').length ? o.all('e') : o.rest.length ? [o.rest.shift()!] : [];
  if (!scripts.length) throw usage('no script given', "Usage: sed [-nE] 's/old/new/g' [handle]");
  const cmds = parseSed(scripts.join('\n'), o.has('E') || o.has('r') ? 'ere' : 'bre');
  const text = input(o.rest, stdin, env);
  const ls = lines(text);
  const noFinalNl = lacksNewline(text);
  // Output items with whether they end in a newline: printing the unterminated last line leaves
  // it unterminated, but any later output first supplies the missing newline (as GNU sed does).
  const out: string[] = [];
  let endNl = true;
  const emit = (s: string, nl = true) => { out.push(s); endNl = nl; };
  const auto = !o.has('n');
  const matchesAddr = (a: Addr, n: number, l: string) =>
    a.t === 'line' ? n === a.n
    : a.t === 'last' ? n === ls.length
    : a.t === 'step' ? (a.step <= 0 ? n === a.first : n >= a.first && (n - a.first) % a.step === 0)
    : a.t === 're' ? test(a.re, l)
    : false;
  const selects = (c: SedCmd, n: number, l: string): boolean => {
    let r: boolean;
    if (!c.a1) r = true;
    else if (!c.a2) r = matchesAddr(c.a1, n, l);
    else if (c.active) {
      r = true;
      const a2 = c.a2;
      const done = a2.t === 'line' ? n >= a2.n : a2.t === 'plus' || a2.t === 'mult' ? n >= c.endLine! : matchesAddr(a2, n, l);
      if (done) c.active = false;
    } else if (matchesAddr(c.a1, n, l)) {
      r = true;
      const a2 = c.a2;
      if (a2.t === 'line') c.active = a2.n > n;
      else if (a2.t === 'plus') { c.endLine = n + a2.n; c.active = a2.n > 0; }
      else if (a2.t === 'mult') { c.endLine = a2.n > 0 ? Math.ceil(n / a2.n) * a2.n : n; c.active = c.endLine > n; }
      else c.active = !(a2.t === 'last' && n === ls.length);
    } else r = false;
    return r !== c.neg;
  };
  outer: for (let idx = 0; idx < ls.length; idx++) {
    let ps = ls[idx];
    const psNl = () => !(noFinalNl && idx === ls.length - 1);
    const appendQ: string[] = [];
    let deleted = false;
    for (const c of cmds) {
      const wasActive = c.active;
      if (!selects(c, idx + 1, ps)) continue;
      switch (c.op) {
        case 's': {
          const r = substitute(ps, c);
          if (r !== null) {
            ps = r;
            if (c.print) emit(ps, psNl());
          }
          break;
        }
        case 'y': ps = Array.from(ps, (ch) => c.y!.get(ch) ?? ch).join(''); break;
        case 'd': deleted = true; break;
        case 'p': emit(ps, psNl()); break;
        case '=': emit(String(idx + 1)); break;
        case 'a': appendQ.push(c.text!); break;
        case 'i': emit(c.text!); break;
        case 'c':
          deleted = true;
          if (!c.a2 || c.neg || !c.active || (wasActive && !c.active)) emit(c.text!);
          break;
        case 'n':
          if (auto) emit(ps, psNl());
          for (const t of appendQ.splice(0)) emit(t);
          if (idx + 1 >= ls.length) { deleted = true; break outer; }
          ps = ls[++idx];
          break;
        case 'q':
          if (auto) emit(ps, psNl());
          for (const t of appendQ) emit(t);
          break outer;
        case 'Q':
          break outer;
      }
      if (deleted) break;
    }
    if (!deleted && auto) emit(ps, psNl());
    for (const t of appendQ) emit(t);
  }
  return ok(out.length ? out.join('\n') + (endNl ? '\n' : '') : '');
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
  const r = env.jq(program, flags, file === undefined ? undefined : resolveHandle(env, file), file === undefined && !nullIn ? stdin : null);
  return ok(r.out, r.code);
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
    for (const f of args[i].slice(1)) {
      if (f === 'n') newline = false;
      else if (f === 'e') escapes = true;
      else escapes = false;
    }
  }
  let s = args.slice(i).join(' ');
  if (escapes) {
    const r = unescape(s, { octal0: true });
    if (r.stop) return ok(r.text);
    s = r.text;
  }
  return ok(s + (newline ? '\n' : ''));
};

// --- printf

/** A C integer argument as printf(1) reads it: decimal, 0x hex, 0 octal, or 'c for a character code. */
function intArg(a: string | undefined): bigint {
  if (a === undefined || a === '') return 0n;
  if (/^['"]/.test(a)) return BigInt(a.length > 1 ? a.codePointAt(1)! : 0);
  const m = /^\s*([-+]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9]\d*)$/.exec(a);
  if (!m) throw usage(`${JSON.stringify(a)}: expected a numeric value`);
  const body = m[2];
  const v = /^0[xX]/.test(body) ? BigInt(body) : /^0[0-7]+$/.test(body) ? BigInt('0o' + body.slice(1)) : BigInt(body);
  return m[1] === '-' ? -v : v;
}

function floatArg(a: string | undefined): number {
  if (a === undefined || a === '') return 0;
  if (/^['"]/.test(a)) return a.length > 1 ? a.codePointAt(1)! : 0;
  const s = a.trim().toLowerCase();
  if (/^[-+]?(inf|infinity)$/.test(s)) return s.startsWith('-') ? -Infinity : Infinity;
  if (/^[-+]?nan$/.test(s)) return NaN;
  if (/^[-+]?0x/.test(s)) {
    const v = parseHexFloat(s.replace(/^\+/, ''));
    if (!Number.isNaN(v)) return v;
  }
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/.test(s)) throw usage(`${JSON.stringify(a)}: expected a numeric value`);
  return parseFloat(s);
}

/** A finite double's exact value as D / 10^k (doubles are dyadic, so this is always exact). */
function exactDecimal(x: number): { d: bigint; k: number } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const lo = view.getUint32(4);
  const expBits = (hi >>> 20) & 0x7ff;
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let e2: number;
  if (expBits === 0) e2 = -1074;
  else { mant |= 1n << 52n; e2 = expBits - 1075; }
  if (e2 >= 0) return { d: mant << BigInt(e2), k: 0 };
  return { d: mant * 5n ** BigInt(-e2), k: -e2 };
}

/** Divide by 10^n, rounding half to even, as glibc printf does for exact ties. */
function roundDiv(d: bigint, n: number): bigint {
  if (n <= 0) return d * 10n ** BigInt(-n);
  const p = 10n ** BigInt(n);
  const q = d / p;
  const r = d % p;
  const twice = r * 2n;
  return twice > p || (twice === p && q % 2n === 1n) ? q + 1n : q;
}

/** C %.<prec>f of |x| (x >= 0, finite). */
function fixedEven(x: number, prec: number): string {
  const { d, k } = exactDecimal(x);
  const q = roundDiv(d, k - prec).toString().padStart(prec + 1, '0');
  return prec ? `${q.slice(0, -prec)}.${q.slice(-prec)}` : q;
}

/** C %.<prec>e of |x| as [mantissa digits with point, decimal exponent]. */
function expEven(x: number, prec: number): [string, number] {
  if (x === 0) return [prec ? '0.' + '0'.repeat(prec) : '0', 0];
  const { d, k } = exactDecimal(x);
  const nd = d.toString().length;
  let e = nd - 1 - k;
  let q = roundDiv(d, nd - (prec + 1)).toString();
  if (q.length > prec + 1) { q = q.slice(0, prec + 1); e++; }
  return [prec ? `${q[0]}.${q.slice(1)}` : q, e];
}

/** C-style %e mantissa/exponent formatting (exponent at least two digits). */
function cExp(v: number, prec: number, upper: boolean): string {
  const [m, e] = expEven(v, prec);
  const s = `${m}e${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`;
  return upper ? s.toUpperCase() : s;
}

function cFloat(v: number, conv: string, prec: number | undefined, alt: boolean): string {
  const upper = conv === conv.toUpperCase();
  if (!Number.isFinite(v)) {
    const s = Number.isNaN(v) ? 'nan' : v < 0 ? '-inf' : 'inf';
    return upper ? s.toUpperCase() : s;
  }
  const lc = conv.toLowerCase();
  if (lc === 'f') {
    const s = fixedEven(v, prec ?? 6);
    return alt && !s.includes('.') ? s + '.' : s;
  }
  if (lc === 'e') return cExp(v, prec ?? 6, upper);
  // %g: %e or %f by exponent, then drop trailing zeros unless '#'.
  const P = prec === undefined ? 6 : prec === 0 ? 1 : prec;
  const X = v === 0 ? 0 : expEven(v, P - 1)[1];
  let s = P > X && X >= -4 ? fixedEven(v, P - 1 - X) : cExp(v, P - 1, upper);
  if (!alt) s = s.replace(/\.?0+(?=$|[eE])/, (z) => (z.includes('.') || s.includes('.') ? '' : z));
  return s;
}

interface Spec { flags: string; width?: number; prec?: number; conv: string }

function formatOne(spec: Spec, arg: string | undefined): string {
  const { flags, conv } = spec;
  let width = spec.width;
  const left = flags.includes('-');
  let body: string;
  let sign = '';
  let zeroOk = flags.includes('0') && !left;
  if (conv === 's' || conv === 'b' || conv === 'c') {
    let s = arg ?? '';
    if (conv === 'c') s = s ? String.fromCodePoint(s.codePointAt(0)!) : '';
    if (conv === 'b') s = unescape(s, { octal0: true }).text;
    if (spec.prec !== undefined && conv !== 'c') s = Array.from(s).slice(0, spec.prec).join('');
    body = s;
    zeroOk = false;
  } else if ('diouxX'.includes(conv)) {
    let v = intArg(arg);
    if (conv === 'd' || conv === 'i') {
      if (v < 0n) { sign = '-'; v = -v; } else if (flags.includes('+')) sign = '+'; else if (flags.includes(' ')) sign = ' ';
      body = v.toString();
    } else {
      const u = BigInt.asUintN(64, v);
      body = conv === 'o' ? u.toString(8) : conv === 'u' ? u.toString() : u.toString(16);
      if (conv === 'X') body = body.toUpperCase();
    }
    if (spec.prec !== undefined) {
      zeroOk = false;
      body = spec.prec === 0 && body === '0' ? '' : body.padStart(spec.prec, '0');
    }
    if (flags.includes('#')) {
      if (conv === 'o' && !body.startsWith('0')) body = '0' + body;
      if ((conv === 'x' || conv === 'X') && v !== 0n) sign = conv === 'x' ? '0x' : '0X';
    }
  } else {
    const v = floatArg(arg);
    if (v < 0 || Object.is(v, -0)) sign = '-';
    else if (flags.includes('+')) sign = '+';
    else if (flags.includes(' ')) sign = ' ';
    body = cFloat(Math.abs(v), conv, spec.prec, flags.includes('#'));
    if (!Number.isFinite(v)) zeroOk = false;
  }
  const len = Array.from(sign + body).length;
  if (width === undefined || len >= width) return sign + body;
  width -= len;
  if (left) return sign + body + ' '.repeat(width);
  return zeroOk ? sign + '0'.repeat(width) + body : ' '.repeat(width) + sign + body;
}

/** printf(1)-style formatting; returns the output and whether \c stopped it early. */
function cPrintf(fmt: string, args: string[]): string {
  let out = '';
  let k = 0;
  let consumed = false;
  do {
    consumed = false;
    for (let i = 0; i < fmt.length; i++) {
      const ch = fmt[i];
      if (ch === '\\') {
        const m = /^\\(?:[0-7]{1,3}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{4}|.)/s.exec(fmt.slice(i))!;
        const r = unescape(m[0], { octal0: false, quote: true });
        if (r.stop) return out;
        out += r.text;
        i += m[0].length - 1;
        continue;
      }
      if (ch !== '%') { out += ch; continue; }
      if (fmt[i + 1] === '%') { out += '%'; i++; continue; }
      const m = /^%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d*))?([hlLqjzt]*)(.?)/.exec(fmt.slice(i))!;
      const conv = m[5];
      if (!conv || !'diouxXfFeEgGcsb'.includes(conv)) {
        throw usage(`%${m[1]}${m[2] ?? ''}${m[3] !== undefined ? '.' + m[3] : ''}${m[4]}${conv}: invalid conversion specification`,
          conv === 'q' ? '%q is not supported.' : 'Supported: %d %i %o %u %x %X %f %e %g %c %s %b and %%.');
      }
      const take = () => { consumed = true; return args[k++]; };
      const width = m[2] === '*' ? Number(intArg(take())) : m[2] !== undefined ? +m[2] : undefined;
      const prec = m[3] === '*' ? Number(intArg(take())) : m[3] !== undefined ? +(m[3] || '0') : undefined;
      const flags = m[1] + (width !== undefined && width < 0 ? '-' : '');
      const arg = take();
      if (conv === 'b') {
        const r = unescape(arg ?? '', { octal0: true });
        out += formatOne({ flags, width: width === undefined ? undefined : Math.abs(width), prec, conv: 's' }, r.text);
        if (r.stop) return out;
      } else {
        out += formatOne({ flags, width: width === undefined ? undefined : Math.abs(width), prec: prec !== undefined && prec < 0 ? undefined : prec, conv }, arg);
      }
      i += m[0].length - 1;
    }
  } while (consumed && k < args.length);
  return out;
}

const printf: Cmd = (args) => {
  const a = args[0] === '--' ? args.slice(1) : args;
  const [fmt, ...rest] = a;
  if (fmt === undefined) throw usage('missing operand');
  return ok(cPrintf(fmt, rest));
};

const seq: Cmd = (args) => {
  const o = getopt(args.map((a) => (/^-\d/.test(a) || /^-\.\d/.test(a) ? `\0${a}` : a)), 'w', 'sf', { '--separator': 's', '--format': 'f', '--equal-width': 'w' });
  const raw = o.rest.map((a) => a.replace(/^\0/, ''));
  if (raw.length < 1 || raw.length > 3) throw usage(raw.length ? `extra operand ${JSON.stringify(raw[3])}` : 'missing operand');
  const nums = raw.map((a) => {
    if (!/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(a)) throw usage(`invalid floating point argument: ${JSON.stringify(a)}`);
    return Number(a);
  });
  const strs = raw.length === 1 ? ['1', '1', raw[0]] : raw.length === 2 ? [raw[0], '1', raw[1]] : raw;
  const [first, step, last] = raw.length === 1 ? [1, 1, nums[0]] : raw.length === 2 ? [nums[0], 1, nums[1]] : nums;
  if (!step) throw usage(`invalid Zero increment value: ${JSON.stringify(strs[1])}`);
  // GNU's precision: the most fractional digits among FIRST and INCREMENT (not LAST).
  const decimals = (s: string) => {
    const m = /^\s*[-+]?\d*(?:\.(\d*))?(?:[eE]([-+]?\d+))?/.exec(s)!;
    return Math.max(0, (m[1]?.length ?? 0) - +(m[2] ?? 0));
  };
  const prec = Math.max(decimals(strs[0]), decimals(strs[1]));
  const fmt = o.val('f');
  if (fmt !== undefined) {
    const specs = fmt.replace(/%%/g, '').match(/%[^a-zA-Z%]*[a-zA-Z]/g) ?? [];
    if (specs.length !== 1 || !/[eEfFgGaA]$/.test(specs[0])) throw usage(`format ${JSON.stringify(fmt)} must contain exactly one floating-point directive`, 'e.g. seq -f "%03g" 10');
  }
  const out: string[] = [];
  for (let n = 0; ; n++) {
    const v = first + n * step;
    if (step > 0 ? v > last + Math.abs(step) * 1e-12 : v < last - Math.abs(step) * 1e-12) break;
    if (fmt !== undefined) out.push(cPrintf(fmt.replace(/\\/g, '\\\\'), [String(v)]));
    else out.push(prec ? (v < 0 ? '-' : '') + fixedEven(Math.abs(v), prec) : String(Math.round(v)));
    if (out.length > 1_000_000) throw usage('too many lines (max 1,000,000)');
  }
  if (o.has('w') && fmt === undefined) {
    const w = Math.max(...out.map((s) => s.length));
    for (let k = 0; k < out.length; k++) {
      const s = out[k];
      out[k] = s.startsWith('-') ? '-' + s.slice(1).padStart(w - 1, '0') : s.padStart(w, '0');
    }
  }
  const sep = o.val('s');
  return ok(out.length ? (sep === undefined ? unlines(out) : out.join(sep) + '\n') : '');
};

const nl: Cmd = (args, stdin, env) => {
  const o = getopt(args, '', 'bswnvi', {
    '--body-numbering': 'b', '--number-separator': 's', '--number-width': 'w', '--number-format': 'n',
    '--starting-line-number': 'v', '--line-increment': 'i',
  });
  const style = o.val('b') ?? 't';
  let select: (l: string) => boolean;
  if (style === 'a') select = () => true;
  else if (style === 't') select = (l) => l !== '';
  else if (style === 'n') select = () => false;
  else if (style.startsWith('p')) {
    const re = compileRe(style.slice(1), 'bre');
    select = (l) => test(re, l);
  } else throw usage(`invalid body numbering style: ${JSON.stringify(style)}`);
  const sep = o.val('s') ?? '\t';
  const w = int(o.val('w') ?? '6', 'line number field width');
  const fmtN = o.val('n') ?? 'rn';
  if (!['ln', 'rn', 'rz'].includes(fmtN)) throw usage(`invalid line numbering format: ${JSON.stringify(fmtN)}`);
  let n = int(o.val('v') ?? '1', 'starting line number');
  const inc = int(o.val('i') ?? '1', 'line number increment');
  const num = (k: number) => {
    const s = String(k);
    if (fmtN === 'ln') return s.padEnd(w);
    if (fmtN === 'rz') return k < 0 ? '-' + String(-k).padStart(w - 1, '0') : s.padStart(w, '0');
    return s.padStart(w);
  };
  const blank = ' '.repeat(w + sep.length);
  const text = input(o.rest, stdin, env);
  return ok(unlines(lines(text).map((l) => {
    if (!select(l)) return blank + l;
    const s = num(n) + sep + l;
    n += inc;
    return s;
  })));
};

/** GNU tac: lines are newline-terminated records, reversed per input; an unterminated last record stays unterminated. */
const tac: Cmd = (args, stdin, env) => {
  if (args.some((a) => a.startsWith('-') && a !== '-')) throw usage(`unknown option ${args.find((a) => a.startsWith('-'))}`);
  return ok(inputs(args, stdin, env).map(({ text }) => (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).reverse().join('')).join(''));
};

const rev: Cmd = (args, stdin, env) => {
  if (args.some((a) => a.startsWith('-') && a !== '-')) throw usage(`unknown option ${args.find((a) => a.startsWith('-'))}`);
  return ok(inputs(args, stdin, env).map(({ text }) => unlinesLike(lines(text).map((l) => Array.from(l).reverse().join('')), true, text)).join(''));
};

const column: Cmd = (args, stdin, env) => {
  const o = getopt(args, 'tx', 'soc', { '--table': 't', '--separator': 's', '--output-separator': 'o', '--output-width': 'c', '--fillrows': 'x' });
  const text = input(o.rest, stdin, env);
  const width = (s: string) => Array.from(s).length;
  if (o.has('t')) {
    const seps = o.val('s');
    const rows = lines(text)
      .filter((l) => (seps ? l !== '' : l.trim() !== ''))
      .map((l) => (seps ? l.split(new RegExp(`[${seps.replace(/[\]\\^-]/g, '\\$&')}]`, 'u')) : l.trim().split(/\s+/)));
    const ncols = Math.max(0, ...rows.map((r) => r.length));
    const widths: number[] = [];
    for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, width(c))));
    const osep = o.val('o') ?? '  ';
    return ok(unlines(rows.map((r) => {
      let s = '';
      for (let i = 0; i < ncols; i++) {
        const c = r[i] ?? '';
        s += i === ncols - 1 ? c : c + ' '.repeat(widths[i] - width(c)) + osep;
      }
      return s;
    })));
  }
  // Fill mode, as util-linux: entries in tab-aligned columns across an 80-column page.
  const ents = lines(text).filter((l) => l !== '');
  if (!ents.length) return ok('');
  const term = int(o.val('c') ?? '80', 'output width');
  const maxlen = (Math.max(...ents.map(width)) + 8) & ~7;
  if (maxlen >= term) return ok(unlines(ents));
  const numcols = Math.floor(term / maxlen);
  const tabTo = (from: number, to: number) => {
    let s = '';
    for (let c = from; c < to; c = (c + 8) & ~7) s += '\t';
    return s;
  };
  let out = '';
  if (o.has('x')) {
    let chcnt = 0;
    let col = 0;
    let endcol = maxlen;
    for (let k = 0; k < ents.length; k++) {
      out += ents[k];
      chcnt += width(ents[k]);
      if (k + 1 === ents.length) break;
      if (++col === numcols) { out += '\n'; chcnt = 0; col = 0; endcol = maxlen; }
      else {
        let next: number;
        while ((next = (chcnt + 8) & ~7) <= endcol) { out += '\t'; chcnt = next; }
        endcol += maxlen;
      }
    }
    return ok(out + '\n');
  }
  const numrows = Math.ceil(ents.length / numcols);
  for (let row = 0; row < numrows; row++) {
    let endcol = maxlen;
    let chcnt = 0;
    for (let base = row, col = 0; col < numcols; col++) {
      out += ents[base];
      chcnt += width(ents[base]);
      if ((base += numrows) >= ents.length) break;
      out += tabTo(chcnt, endcol);
      chcnt = Math.max(chcnt, endcol);
      endcol += maxlen;
    }
    out += '\n';
  }
  return ok(out);
};

const paste: Cmd = (args, stdin, env) => {
  const o = getopt(args, 's', 'd', { '--serial': 's', '--delimiters': 'd' });
  const dspec = o.val('d') ?? '\t';
  const delims: string[] = [];
  for (let i = 0; i < dspec.length; i++) {
    if (dspec[i] === '\\') {
      if (i + 1 >= dspec.length) throw usage(`delimiter list ends with an unescaped backslash: ${dspec}`);
      const c = dspec[++i];
      delims.push(c === 'n' ? '\n' : c === 't' ? '\t' : c === '0' ? '' : c);
    } else delims.push(dspec[i]);
  }
  if (!delims.length) delims.push('');
  const names = o.rest.length ? o.rest : ['-'];
  const stdinLines = lines(stdin ?? '');
  let si = 0;
  const join = (cells: string[]) => cells.map((c, i) => (i === 0 ? c : delims[(i - 1) % delims.length] + c)).join('');
  if (o.has('s')) {
    return ok(names.map((f) => join(f === '-' ? stdinLines.splice(0) : lines(readHandle(env, f)))).map((l) => l + '\n').join(''));
  }
  // Each `-` takes the next line of stdin in turn, so `paste - -` pairs up lines.
  const files = names.map((f) => (f === '-' ? null : lines(readHandle(env, f))));
  const out: string[] = [];
  for (let row = 0; ; row++) {
    let live = false;
    const cells = files.map((f) => {
      if (f === null) {
        if (si < stdinLines.length) { live = true; return stdinLines[si++]; }
        return '';
      }
      if (row < f.length) { live = true; return f[row]; }
      return '';
    });
    if (!live) break;
    out.push(join(cells));
  }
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

const ls: Cmd = (args, _s, env) => {
  const names = args.filter((a) => !a.startsWith('-'));
  const all = env.list();
  if (!names.length) return ok(all);
  const want = names.map((n) => resolveHandle(env, n));
  return ok(unlines(lines(all).filter((l) => want.some((w) => l.startsWith(`${w}:`)))));
};

export const COMMANDS: Record<string, Cmd> = {
  cat, head, tail, cut, grep, sort, uniq, wc, tr, sed, jq, sql, echo, printf, seq, nl, tac, rev, column, paste, tee, ls,
  egrep: (a, s, e) => grep(['-E', ...a], s, e),
  fgrep: (a, s, e) => grep(['-F', ...a], s, e),
  describe: (args, _s, env) => {
    if (!args.length) throw usage('usage: describe NAME');
    return ok(args.map((a) => env.describe(resolveHandle(env, a))).join('\n'));
  },
  true: () => ok(''),
  false: () => ok('', 1),
};

const NO_PROGRAMS = 'Programs and interpreters cannot run in sandcast. Use sql (aggregation, joins), jq (JSON) or the built-in text commands.';
const NO_CONTROL = 'There is no control flow or test command. Chain commands with ; && || and pipes; use sql or jq for conditional logic.';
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
  if: ['control flow is not supported', NO_CONTROL], then: ['control flow is not supported', NO_CONTROL],
  for: ['loops are not supported', NO_CONTROL], while: ['loops are not supported', NO_CONTROL],
  until: ['loops are not supported', NO_CONTROL], case: ['control flow is not supported', NO_CONTROL],
  function: ['functions are not supported', NO_CONTROL], '!': ['pipeline negation is not supported', NO_CONTROL],
  '[': ['test expressions are not supported', NO_CONTROL], '[[': ['test expressions are not supported', NO_CONTROL],
  test: ['test is not available', NO_CONTROL], '{': ['command grouping is not supported', NO_CONTROL],
  export: ['there are no shell variables', 'Write values literally.'], set: ['there are no shell options', 'Each command runs as written.'],
  read: ['there are no shell variables', 'Use the built-in text commands on handles directly.'],
  exit: ['exit is not available', 'The status of the last command is reported.'],
};
