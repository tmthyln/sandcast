// Main-thread client. All work happens in a dedicated Web Worker. Each call has a deadline; if
// a program runs past it, the worker is terminated (the only reliable way to stop a busy wasm
// loop), a fresh one is started, and the handles that existed before the call are rebuilt by
// replaying the loads and runs that produced them.
import type { WorkerRequest, WorkerResponse } from './protocol.ts';
import { formatResult, parseToolInput } from './tool.ts';
import type { ExportFormat, HandleInfo, Limits, LoadOptions, RunRequest, RunResult } from './types.ts';

export interface SandpipeOptions {
  /** Per-call time limit. Default 10 s. */
  timeoutMs?: number;
  /** Time limit for starting a worker and replaying state after a restart. Default 60 s. */
  startupTimeoutMs?: number;
  limits?: Partial<Limits>;
  /**
   * URL of a directory serving the package's `dist/` files (worker.js and the .wasm files), for
   * setups where the bundler doesn't handle `new URL(…, import.meta.url)` or the files are
   * deployed separately. Must be same-origin (browsers only start same-origin workers).
   * Default: next to this module.
   */
  assetBaseUrl?: string | URL;
  /** Override how the worker is created (e.g. for a custom bundler setup). */
  createWorker?: () => Worker;
}

type Op =
  | { kind: 'load'; name: string; data: unknown; opts: LoadOptions }
  | { kind: 'run'; req: RunRequest }
  | { kind: 'drop'; name: string };

class Timeout extends Error {}

// Keep this a literal `new Worker(new URL('./worker.ts', import.meta.url), …)`: bundlers detect the
// pattern, and the package build rewrites the path to './worker.js'.
const defaultWorker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'sandpipe' });

/** Directory URL with a trailing slash, resolved against the page. */
const dirUrl = (u: string | URL) => {
  const s = new URL(u, globalThis.location?.href).href;
  return s.endsWith('/') ? s : s + '/';
};

export class Sandpipe {
  private worker!: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private queue: Promise<unknown> = Promise.resolve();
  /** Successful state-changing operations, for rebuilding after a restart. */
  private log: Op[] = [];
  private readonly timeoutMs: number;
  private readonly startupTimeoutMs: number;
  /** Number of times the worker has been restarted after a timeout. */
  restarts = 0;

  private constructor(private opts: SandpipeOptions) {
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 60_000;
  }

  static async create(opts: SandpipeOptions = {}): Promise<Sandpipe> {
    const sp = new Sandpipe(opts);
    await sp.start();
    return sp;
  }

  // ------------------------------------------------------------ public API

  load(name: string, data: unknown, opts: LoadOptions = {}): Promise<RunResult> {
    return this.mutate({ kind: 'load', name, data, opts }, () => this.call('load', [name, data, opts]) as Promise<RunResult>);
  }

  run(req: RunRequest): Promise<RunResult> {
    return this.mutate({ kind: 'run', req }, () => this.call('run', [req]) as Promise<RunResult>);
  }

  /** Run untrusted tool-call input from a model and return the text to send back as the tool result. */
  async callTool(input: unknown): Promise<string> {
    const req = parseToolInput(input);
    if ('error' in req) return `error: ${req.error}`;
    return formatResult(await this.run(req));
  }

  list(): Promise<HandleInfo[]> {
    return this.serial(() => this.call('list', [])) as Promise<HandleInfo[]>;
  }

  describe(name: string): Promise<string> {
    return this.serial(() => this.call('describe', [name])) as Promise<string>;
  }

  async drop(name: string): Promise<void> {
    await this.serial(async () => {
      await this.call('drop', [name]);
      this.log.push({ kind: 'drop', name });
    });
  }

  export(name: string, format: ExportFormat = 'rows'): Promise<unknown> {
    return this.serial(() => this.call('export', [name, format]));
  }

  dispose(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('sandpipe disposed'));
    this.pending.clear();
  }

  // ------------------------------------------------------------ internals

  private async mutate(op: Op, fn: () => Promise<RunResult>): Promise<RunResult> {
    return this.serial(async () => {
      try {
        const r = await fn();
        if (r.ok) {
          // Record the name the result actually got, so replay recreates the same handles.
          this.log.push(op.kind === 'run' ? { kind: 'run', req: { ...op.req, as: r.handle.name } } : op);
        }
        return r;
      } catch (e) {
        if (!(e instanceof Timeout)) throw e;
        await this.restart();
        return {
          ok: false,
          error: `timed out after ${this.timeoutMs} ms`,
          hint: 'The program was stopped and the sandbox restarted; existing handles are intact. Try a smaller input (LIMIT / head) or a simpler program.',
        } satisfies RunResult;
      }
    });
  }

  /** Run calls one at a time so each deadline covers only its own execution. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => {});
    return p;
  }

  private call(method: WorkerRequest['method'], args: unknown[], timeoutMs = this.timeoutMs): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Timeout(`sandpipe: ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.worker.postMessage({ id, method, args } as WorkerRequest);
    });
  }

  private async start(): Promise<void> {
    const base = this.opts.assetBaseUrl === undefined ? undefined : dirUrl(this.opts.assetBaseUrl);
    this.worker = this.opts.createWorker
      ? this.opts.createWorker()
      : base
        ? new Worker(new URL('worker.js', base), { type: 'module', name: 'sandpipe' })
        : defaultWorker();
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const p = this.pending.get(ev.data.id);
      if (!p) return;
      this.pending.delete(ev.data.id);
      if (ev.data.ok) p.resolve(ev.data.value);
      else p.reject(new Error(ev.data.error));
    };
    this.worker.onerror = (ev) => {
      for (const p of this.pending.values()) p.reject(new Error(`sandpipe worker error: ${ev.message}`));
      this.pending.clear();
    };
    await this.call('init', [{ limits: this.opts.limits ?? {}, assetBaseUrl: base }], this.startupTimeoutMs);
  }

  private async restart(): Promise<void> {
    this.restarts++;
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('sandpipe worker restarted'));
    this.pending.clear();
    await this.start();
    for (const op of this.log) {
      if (op.kind === 'load') await this.call('load', [op.name, op.data, op.opts], this.startupTimeoutMs);
      else if (op.kind === 'run') await this.call('run', [op.req], this.startupTimeoutMs);
      else await this.call('drop', [op.name], this.startupTimeoutMs);
    }
  }
}
