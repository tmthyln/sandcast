// A deliberately small POSIX-shell subset: words, quotes, pipes, `;` `&&` `||`, redirections
// to/from handles, and pathname globs (matched against handle names, since handles act as
// files). There is no other expansion: no variables, command substitution, brace or tilde
// expansion, and no subshells. Anything that would need them is rejected with a clear message
// rather than silently misread.
import { SandcastError } from '../types.ts';

export interface Command {
  argv: string[];
  /** For each argv entry with unquoted glob characters, the pattern to match handle names. */
  globs?: (RegExp | undefined)[];
  /** `> name` / `>> name` */
  out?: { name: string; append: boolean };
  /** `< name` */
  in?: string;
  /** stdout sent to /dev/null */
  discardOut?: boolean;
  /** `2>/dev/null` */
  discardErr?: boolean;
  /** `2>&1` */
  mergeErr?: boolean;
}

export type Pipeline = Command[];
export interface AndOr {
  first: Pipeline;
  rest: { op: '&&' | '||'; pipeline: Pipeline }[];
}
export type Script = AndOr[];

type Tok = { t: 'word'; v: string; glob?: RegExp } | { t: 'op'; v: string };

const unsupported = (what: string, hint?: string) =>
  new SandcastError(`shell: ${what} is not supported`, hint ?? 'sandcast runs a fixed set of built-in commands with no expansion; quote arguments literally.');

const reEscape = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** Characters that end an unquoted word (or a bracket expression scan). */
const META = ' \t\r\n;|&<>()\'"`';

export function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let word: string | null = null;
  let pat = ''; // regex source for the word, with quoted characters escaped
  let globby = false;
  const add = (s: string, re = reEscape(s)) => {
    word = (word ?? '') + s;
    pat += re;
  };
  const flush = () => {
    if (word !== null) toks.push(globby ? { t: 'word', v: word, glob: new RegExp(`^${pat}$`, 'u') } : { t: 'word', v: word });
    word = null;
    pat = '';
    globby = false;
  };
  const op = (v: string) => {
    flush();
    toks.push({ t: 'op', v });
  };
  const varError = (next: string) =>
    unsupported(next === '(' ? 'command substitution' : `variable expansion ($${next}…)`,
      'There are no shell variables. Write values literally, or use single quotes for a literal $.');

  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r') {
      flush();
      i++;
    } else if (c === '\\' && src[i + 1] === '\n') {
      i += 2; // line continuation
    } else if (c === '\n' || c === ';') {
      op(';');
      i++;
    } else if (c === '#' && word === null) {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new SandcastError('shell: unterminated single quote');
      add(src.slice(i + 1, end));
      i = end + 1;
    } else if (c === '"') {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new SandcastError('shell: unterminated double quote');
        const d = src[i];
        if (d === '"') break;
        if (d === '\\' && i + 1 < src.length && '"\\$`\n'.includes(src[i + 1])) {
          if (src[i + 1] !== '\n') s += src[i + 1];
          i += 2;
          continue;
        }
        if (d === '`') throw unsupported('command substitution');
        if (d === '$' && /[A-Za-z_{(0-9@*#?!-]/.test(src[i + 1] ?? '')) throw varError(src[i + 1]);
        s += d;
        i++;
      }
      add(s);
      i++;
    } else if (c === '$' && src[i + 1] === "'") {
      // ANSI-C quoting, e.g. $'\t' — commonly used for tab delimiters.
      let s = '';
      i += 2;
      const esc: Record<string, string> = {
        n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?',
      };
      for (;;) {
        if (i >= src.length) throw new SandcastError("shell: unterminated $'...' quote");
        if (src[i] === "'") break;
        let m: RegExpExecArray | null;
        if (src[i] !== '\\') s += src[i++];
        else if (esc[src[i + 1]] !== undefined) { s += esc[src[i + 1]]; i += 2; }
        else if ((m = /^x([0-9a-fA-F]{1,2})/.exec(src.slice(i + 1)))) { s += String.fromCharCode(parseInt(m[1], 16)); i += 1 + m[0].length; }
        else if ((m = /^[0-7]{1,3}/.exec(src.slice(i + 1)))) { s += String.fromCharCode(parseInt(m[0], 8) & 0xff); i += 1 + m[0].length; }
        else { s += src[i] + (src[i + 1] ?? ''); i += 2; }
      }
      add(s);
      i++;
    } else if (c === '\\') {
      add(src[i + 1] ?? '');
      i += 2;
    } else if (c === '|') {
      if (src[i + 1] === '|') { op('||'); i += 2; } else { op('|'); i++; }
    } else if (c === '&') {
      if (src[i + 1] === '&') { op('&&'); i += 2; }
      else if (src[i + 1] === '>') throw unsupported('&> redirection', 'Use > name 2>&1.');
      else throw unsupported('background jobs (&)');
    } else if (c === '>' || c === '<') {
      // An all-digit word directly before the operator is a file descriptor.
      const fd = word !== null && /^\d+$/.test(word) && !globby ? word : null;
      if (fd !== null) { word = null; pat = ''; }
      if (fd !== null && fd !== '1' && fd !== '2') throw unsupported(`file descriptor ${fd}`, 'Only stdout (1) and stderr (2) exist.');
      if (c === '<') {
        if (src[i + 1] === '<') throw unsupported('here-documents and here-strings (<<, <<<)', 'Load the data as a handle instead, or use echo.');
        if (fd === '2') throw unsupported('redirecting stdin from fd 2');
        op('<');
        i++;
        continue;
      }
      const append = src[i + 1] === '>';
      const j = i + (append ? 2 : 1);
      if (src[j] === '&') {
        if (fd === '2' && !append && src[j + 1] === '1') { op('2>&1'); i = j + 2; continue; }
        throw unsupported(`${fd ?? ''}${append ? '>>' : '>'}&${src[j + 1] ?? ''}`, 'Only 2>&1 is supported; there is no separate stderr stream to write to.');
      }
      if (src[j] === '|') throw unsupported('>| redirection', 'Use > name.');
      op(fd === '2' ? '2>' : append ? '>>' : '>');
      i = j;
    } else if (c === '(' || c === ')') {
      throw unsupported('subshells and grouping ( )');
    } else if (c === '`') {
      throw unsupported('command substitution');
    } else if (c === '$' && /[A-Za-z_{(0-9@*#?!-]/.test(src[i + 1] ?? '')) {
      throw varError(src[i + 1]);
    } else if (c === '~' && word === null) {
      throw unsupported('tilde expansion (~)', 'There is no home directory; quote it (\'~\') for a literal tilde.');
    } else if (c === '{' && braceExpands(src, i)) {
      throw unsupported('brace expansion ({a,b} / {1..3})', 'Write the words out, use seq for ranges, or quote the braces.');
    } else if (c === '*' || c === '?') {
      add(c, c === '*' ? '.*' : '.');
      globby = true;
      i++;
    } else if (c === '[' && bracketEnd(src, i) > 0) {
      const end = bracketEnd(src, i);
      const body = src.slice(i + 1, end);
      add(src.slice(i, end + 1), globBracket(body));
      globby = true;
      i = end + 1;
    } else {
      add(c);
      i++;
    }
  }
  flush();
  return toks;
}

/** Index of the `]` closing an unquoted glob bracket expression starting at i, or -1. */
function bracketEnd(src: string, i: number): number {
  let j = i + 1;
  if (src[j] === '!' || src[j] === '^') j++;
  if (src[j] === ']') j++;
  while (j < src.length && !META.includes(src[j]) && src[j] !== '\\') {
    if (src.startsWith('[:', j)) {
      const k = src.indexOf(':]', j + 2);
      if (k < 0) return -1;
      j = k + 2;
      continue;
    }
    if (src[j] === ']') return j;
    j++;
  }
  return -1;
}

const GLOB_CLASSES: Record<string, string> = {
  alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z', space: '\\s', blank: ' \\t',
  punct: '!-/:-@\\[-`{-~', xdigit: '0-9A-Fa-f', word: '\\w',
};

function globBracket(body: string): string {
  let neg = false;
  if (body[0] === '!' || body[0] === '^') { neg = true; body = body.slice(1); }
  let out = '';
  for (let j = 0; j < body.length; j++) {
    const m = /^\[:(\w+):\]/.exec(body.slice(j));
    if (m) {
      out += GLOB_CLASSES[m[1]] ?? '';
      j += m[0].length - 1;
    } else if (body[j] === '-' && j > 0 && j < body.length - 1) out += '-';
    else out += body[j].replace(/[\\\]\[^-]/, '\\$&');
  }
  return `[${neg ? '^' : ''}${out}]`;
}

/** Whether an unquoted `{` at i begins something bash would brace-expand. */
function braceExpands(src: string, i: number): boolean {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (META.includes(ch)) return false;
    if (ch === '{') depth++;
    else if (ch === '}') {
      if (--depth === 0) {
        const body = src.slice(i + 1, j);
        return /,/.test(body) || /^(-?\d+|[a-zA-Z])\.\.(-?\d+|[a-zA-Z])(\.\.-?\d+)?$/.test(body);
      }
    }
  }
  return false;
}

export function parse(src: string): Script {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];

  const command = (): Command => {
    const cmd: Command = { argv: [] };
    const globs: (RegExp | undefined)[] = [];
    while (p < toks.length) {
      const tk = toks[p];
      if (tk.t === 'word') {
        if (cmd.argv.length === 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tk.v)) {
          throw unsupported('variable assignment', 'There are no shell variables; write values literally.');
        }
        cmd.argv.push(tk.v);
        globs.push(tk.glob);
        p++;
        continue;
      }
      if (tk.v === '>' || tk.v === '>>' || tk.v === '<' || tk.v === '2>') {
        p++;
        const target = toks[p];
        if (!target || target.t !== 'word') throw new SandcastError(`shell: ${tk.v} needs a handle name`);
        p++;
        if (tk.v === '2>') {
          if (target.v !== '/dev/null') throw unsupported('redirecting stderr to a handle', 'Use 2>/dev/null or 2>&1.');
          cmd.discardErr = true;
        } else if (tk.v === '<') cmd.in = target.v;
        else if (target.v === '/dev/null') cmd.discardOut = true;
        else cmd.out = { name: target.v, append: tk.v === '>>' };
        continue;
      }
      if (tk.v === '2>&1') {
        cmd.mergeErr = true;
        p++;
        continue;
      }
      break;
    }
    if (cmd.argv.length === 0) throw new SandcastError('shell: syntax error: expected a command');
    if (globs.some(Boolean)) cmd.globs = globs;
    return cmd;
  };

  const pipeline = (): Pipeline => {
    const cmds = [command()];
    while (peek()?.t === 'op' && peek().v === '|') {
      p++;
      cmds.push(command());
    }
    return cmds;
  };

  const script: Script = [];
  while (p < toks.length) {
    if (peek().t === 'op' && peek().v === ';') { p++; continue; }
    const ao: AndOr = { first: pipeline(), rest: [] };
    while (peek()?.t === 'op' && (peek().v === '&&' || peek().v === '||')) {
      const op = peek().v as '&&' | '||';
      p++;
      while (peek()?.t === 'op' && peek().v === ';') p++; // allow newline after && / ||
      ao.rest.push({ op, pipeline: pipeline() });
    }
    const next = peek();
    if (next && !(next.t === 'op' && next.v === ';')) throw new SandcastError(`shell: syntax error near ${JSON.stringify(next.v)}`);
    script.push(ao);
  }
  return script;
}
