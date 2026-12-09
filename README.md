# sandpipe

Sandboxed, in-browser data manipulation for agents. An agent gets one tool and three languages
it already knows, all running over named datasets ("handles"):

| lang  | what it is | engine |
|-------|------------|--------|
| `sql` | one DuckDB query (`SELECT` / `WITH` / `FROM` …) — joins, window functions, `GROUP BY ALL`, structs/lists for nested JSON | DuckDB-WASM (synchronous build) |
| `jq`  | a jq 1.8 filter; other handles are available as `$name` | jq-wasm |
| `sh`  | a pipeline of built-ins over handles-as-files: `cat head tail cut grep sed sort uniq wc tr jq sql seq nl tac rev column paste tee echo printf ls describe`, with `\| ; && \|\| > >>` | our own parser + commands, RE2 regexes |

Every call saves its result as a new handle (`as`, or `r1`, `r2`, …) and returns a truncated,
agent-readable preview, so the agent chains steps by name instead of round-tripping data
through its context.

```ts
import { Sandpipe, sandpipeTool, formatHandles } from 'sandpipe';

const sp = await Sandpipe.create({ timeoutMs: 10_000 });
await sp.load('orders', csvText);          // format sniffed: csv/tsv/json/jsonl/text
await sp.load('users', [{ id: 'alice' }]);  // JS values load as JSON

// Give the model `sandpipeTool` (Anthropic tool format) plus formatHandles(await sp.list())
// in the system prompt; then for each tool_use block:
const text = await sp.callTool(block.input); // -> "ok: r1: table, 4 rows × 2 cols (...)\n| ... |"
```

## Security model

The agent never supplies JavaScript, only programs in three interpreted languages, and each
interpreter is locked down:

- **Isolation and time.** Everything runs in a dedicated Web Worker. Each call has a deadline.
  On timeout the worker is terminated (the only reliable way to stop a busy wasm loop), restarted,
  and its handles rebuilt by replaying the loads/runs that made them.
- **DuckDB.** Before any agent SQL runs: `enable_external_access=false`,
  `allowed_directories=['/sp/']` (our own ingestion only), extension autoload/autoinstall off,
  memory limit, single thread, then `lock_configuration=true`. Agent SQL must be exactly one
  query (checked with DuckDB's tokenizer), which is then wrapped in `CREATE TABLE … AS`, so no
  DDL/DML/`COPY`/`ATTACH`/`INSTALL`/`SET`/`PRAGMA`.
- **jq.** jq-wasm has an isolated in-memory filesystem; flags are allowlisted (no `--rawfile`,
  `--slurpfile`, `-f`, `-L`), and `import`/`include` are rejected.
- **sh.** Not a real shell: no expansion of any kind (variables, globs, command substitution,
  subshells, here-docs), no external programs, no filesystem. Redirections read and write
  handles. Regexes use RE2 (linear time, so no ReDoS); backreferences are rejected rather than
  misread.

Known gaps: jq's own regex functions (`test`, `match`, `sub`) use Oniguruma, which can
backtrack; the worker timeout is the backstop. Data returned to the agent can contain prompt
injection; label tool results as data in your agent loop.

## Layout

- `src/engine.ts` – handle store, conversions between table/json/text, `run` dispatch
- `src/sql.ts` – DuckDB lockdown, ingestion (CSV via DuckDB's sniffer, JSON via Arrow with
  recursive type inference), query validation
- `src/jq.ts` – jq wrapper and flag allowlist
- `src/shell/` – tokenizer/parser, executor, built-in commands
- `src/tool.ts` – the tool definition and result formatting the model sees
- `src/worker.ts`, `src/client.ts` – browser worker and main-thread client with timeouts
- `src/node.ts` – in-process engine for Node (tests; no timeout enforcement)

## Development

```bash
npm test          # vitest, runs the engine in Node
npm run dev       # playground at http://localhost:5199
npm run typecheck
```

The worker uses Vite `?url` imports for wasm assets and an alias for DuckDB's synchronous
browser build (not in its exports map); see `demo/vite.config.ts`.
