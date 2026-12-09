// A deliberately small POSIX-shell subset: words, quotes, pipes, `;` `&&` `||`, and
// redirections to/from handles. There is no expansion of any kind: no variables, globs,
// command substitution or subshells. Anything that would need them is rejected with a
// clear message rather than silently misread.
import { SandpipeError } from '../types.ts';

export interface Command {
  argv: string[];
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

type Tok = { t: 'word'; v: string } | { t: 'op'; v: string };

const unsupported = (what: string, hint?: string) =>
  new SandpipeError(`shell: ${what} is not supported`, hint ?? 'sandpipe runs a fixed set of built-in commands with no expansion; quote arguments literally.');

export function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let word: string | null = null;
  const flush = () => {
    if (word !== null) toks.push({ t: 'word', v: word });
    word = null;
  };
  const op = (v: string) => {
    flush();
    toks.push({ t: 'op', v });
  };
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
      if (end < 0) throw new SandpipeError('shell: unterminated single quote');
      word = (word ?? '') + src.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new SandpipeError('shell: unterminated double quote');
        const d = src[i];
        if (d === '"') break;
        if (d === '\\' && i + 1 < src.length && '"\\$`\n'.includes(src[i + 1])) {
          if (src[i + 1] !== '\n') s += src[i + 1];
          i += 2;
          continue;
        }
        if (d === '`') throw unsupported('command substitution');
        if (d === '$' && /[A-Za-z_{(0-9@*#?!-]/.test(src[i + 1] ?? '')) {
          throw unsupported(src[i + 1] === '(' ? 'command substitution' : `variable expansion ($${src[i + 1]}…)`,
            'There are no shell variables. Write values literally, or use single quotes for a literal $.');
        }
        s += d;
        i++;
      }
      word = (word ?? '') + s;
      i++;
    } else if (c === '$' && src[i + 1] === "'") {
      // ANSI-C quoting, e.g. $'\t' — commonly used for tab delimiters.
      let s = '';
      i += 2;
      const esc: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '0': '\0' };
      for (;;) {
        if (i >= src.length) throw new SandpipeError("shell: unterminated $'...' quote");
        if (src[i] === "'") break;
        if (src[i] === '\\' && esc[src[i + 1]] !== undefined) {
          s += esc[src[i + 1]];
          i += 2;
        } else s += src[i++];
      }
      word = (word ?? '') + s;
      i++;
    } else if (c === '\\') {
      word = (word ?? '') + (src[i + 1] ?? '');
      i += 2;
    } else if (c === '|') {
      if (src[i + 1] === '|') { op('||'); i += 2; } else { op('|'); i++; }
    } else if (c === '&') {
      if (src[i + 1] === '&') { op('&&'); i += 2; }
      else throw unsupported('background jobs (&)');
    } else if (c === '>' || c === '<') {
      if (c === '>' && word === '2') {
        word = null;
        if (src.startsWith('>&1', i)) { op('2>&1'); i += 3; }
        else { op('2>'); i++; }
      } else if (c === '>' && src[i + 1] === '>') { op('>>'); i += 2; }
      else if (c === '<' && src[i + 1] === '<') throw unsupported('here-documents (<<)', 'Load the data as a handle instead, or use echo.');
      else { op(c); i++; }
    } else if (c === '(' || c === ')') {
      throw unsupported('subshells and grouping ( )');
    } else if (c === '`') {
      throw unsupported('command substitution');
    } else if (c === '$' && /[A-Za-z_{(0-9@*#?!-]/.test(src[i + 1] ?? '')) {
      throw unsupported(src[i + 1] === '(' ? 'command substitution' : `variable expansion ($${src[i + 1]}…)`,
        'There are no shell variables. Write values literally, or use single quotes for a literal $.');
    } else {
      word = (word ?? '') + c;
      i++;
    }
  }
  flush();
  return toks;
}

export function parse(src: string): Script {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];

  const command = (): Command => {
    const cmd: Command = { argv: [] };
    while (p < toks.length) {
      const tk = toks[p];
      if (tk.t === 'word') {
        cmd.argv.push(tk.v);
        p++;
        continue;
      }
      if (tk.v === '>' || tk.v === '>>' || tk.v === '<' || tk.v === '2>') {
        p++;
        const target = toks[p];
        if (!target || target.t !== 'word') throw new SandpipeError(`shell: ${tk.v} needs a handle name`);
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
    if (cmd.argv.length === 0) throw new SandpipeError('shell: syntax error: expected a command');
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
    if (next && !(next.t === 'op' && next.v === ';')) throw new SandpipeError(`shell: syntax error near ${JSON.stringify(next.v)}`);
    script.push(ao);
  }
  return script;
}
