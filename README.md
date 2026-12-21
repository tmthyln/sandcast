# sandcast

Sandboxed, in-browser data manipulation for agents. An agent gets one tool and three languages
it already knows, all running over named datasets ("handles"):

| lang  | what it is | engine |
|-------|------------|--------|
| `sql` | one DuckDB query (`SELECT` / `WITH` / `FROM` …) — joins, window functions, `GROUP BY ALL`, structs/lists for nested JSON — or `DESCRIBE` / `SUMMARIZE` / `SHOW` of a handle or query | DuckDB-WASM (synchronous build) |
| `jq`  | a jq 1.8 filter; other handles are available as `$name` | jq-wasm |
| `sh`  | a pipeline of built-ins over handles-as-files: `cat head tail cut grep sed sort uniq wc tr jq sql seq nl tac rev column paste tee echo printf ls describe`, with `\| ; && \|\| > >>` and globs over handle names | our own parser + commands, RE2 regexes |

Every call saves its result as a new handle (`as`, or `r1`, `r2`, …) and returns a truncated,
agent-readable preview, so the agent chains steps by name instead of round-tripping data
through its context.

```ts
import { Sandcast, sandcastTool, formatHandles } from 'sandcast';

const sp = await Sandcast.create({ timeoutMs: 10_000 });
await sp.load('orders', csvText);          // format sniffed: csv/tsv/json/jsonl/text
await sp.load('users', [{ id: 'alice' }]);  // JS values load as JSON

// Give the model `sandcastTool` (Anthropic tool format) plus formatHandles(await sp.list())
// in the system prompt; then for each tool_use block:
const text = await sp.callTool(block.input); // -> "ok: r1: table, 4 rows × 2 cols (...)\n| ... |"
```

On a server, `sandcast/node` runs the same engine in-process (no worker, so no timeouts; bring
your own isolation):

```ts
import { createNodeEngine } from 'sandcast/node';

const engine = await createNodeEngine();
engine.load('orders', csvText);
const result = engine.run({ lang: 'sql', program: 'SELECT count(*) FROM orders' });
```

## Installing

The package is self-contained: DuckDB, jq, Arrow and RE2 are bundled into `dist/` along with
their wasm files, so it has **no runtime dependencies** and never fetches anything at runtime
(DuckDB extension downloads are disabled). The tarball is ~18 MB (~81 MB unpacked, mostly the
two DuckDB wasm builds). Requires Node ≥ 20 for `sandcast/node`; ES2022 browsers with module
workers for the client.

**From npm:**

```bash
npm install sandcast
```

**Build the tarball** (on a machine with this repo and its dev dependencies):

```bash
npm ci && npm pack     # runs the build via `prepack`; writes sandcast-<version>.tgz
```

**Airgapped install.** Copy the `.tgz` across and install it directly. Because it has no
dependencies, npm needs no registry and no cache:

```bash
npm install ./sandcast-0.1.0.tgz --offline
```

**Private npm mirror** (Verdaccio, Artifactory, Nexus, …). Publish the tarball once, then
install by name as usual:

```bash
npm publish ./sandcast-0.1.0.tgz --registry https://npm.internal.example/
npm install sandcast --registry https://npm.internal.example/
```

Publishing the prebuilt tarball doesn't run any scripts, so the publishing machine doesn't need
the dev dependencies. (That also skips the pre-publish checks, so publish to the public registry
from the repo with plain `npm publish` instead.) npm uploads the tarball base64-encoded in one
request (~24 MB), which is over some registries' default upload limit; on Verdaccio set
`max_body_size: 100mb`.

## Deploying in a web app

The browser client starts its worker with `new Worker(new URL('./worker.js', import.meta.url))`,
and the worker finds its wasm the same way, so:

- **Vite:** nothing to configure; the worker and the three `.wasm` files are emitted as assets
  (tested with `vite build` and the dev server). webpack 5 recognises the same pattern but
  hasn't been tested. With Vite you can add
  `optimizeDeps: { exclude: ['sandcast'] }` if the dev server's dependency pre-bundling ever
  breaks those relative URLs (it didn't with Vite 8 in our tests).
- **No bundler, or one that doesn't handle `new URL(…, import.meta.url)`:** serve
  `node_modules/sandcast/dist/` as static files (it has no bare imports, so browsers load it
  as-is), and either import `index.js` from there or point the client at it:

  ```ts
  const sp = await Sandcast.create({ assetBaseUrl: '/static/sandcast/' }); // worker.js + *.wasm
  ```

  The directory must be same-origin (browsers only start same-origin workers), and the server
  should send `.wasm` as `application/wasm`.

The wasm files are large (34 MB and 38 MB; about 8 MB each gzipped), so enable compression for
them. Browsers download only one of the two DuckDB builds (`eh` on anything current, `mvp` as
the fallback). Third-party licenses for everything bundled are in
`dist/THIRD_PARTY_LICENSES.txt`.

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
  DDL/DML/`COPY`/`ATTACH`/`INSTALL`/`SET`/`PRAGMA`. The read-only `DESCRIBE`, `SUMMARIZE` and
  `SHOW <name>` are also accepted, wrapped as `CREATE TABLE … AS FROM (…)`; DuckDB's parser
  allows only a table name or a query inside them. Catalog listings (`SHOW TABLES`, bare
  `DESCRIBE`) are rejected in favour of `ls`, since they'd expose internal tables.
- **jq.** jq-wasm has an isolated in-memory filesystem; flags are allowlisted (no `--rawfile`,
  `--slurpfile`, `-f`, `-L`), and `import`/`include` are rejected.
- **sh.** Not a real shell: no variables, command substitution, brace or tilde expansion,
  subshells, here-docs or control flow, no external programs, no filesystem. Globs (`* ? [..]`)
  match handle names, since handles act as files. Redirections read and write handles. Commands
  follow GNU coreutils/sed/grep and util-linux behaviour, checked by differential tests against
  the real tools (`test/parity`); options we don't implement are rejected, never ignored. Regexes use RE2 (linear time, so no ReDoS); backreferences are rejected rather than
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
- `src/worker.ts`, `src/client.ts`, `src/protocol.ts` – browser worker and main-thread client
  with timeouts
- `src/node.ts` – in-process engine for Node (`sandcast/node`; no timeout enforcement)
- `src/assets.ts`, `src/node-assets.ts` – where the wasm files are when running from source;
  the build swaps in `build/*.ts`, which point next to the bundled files
- `scripts/build.mjs` – builds `dist/` (esbuild bundles, wasm, `.d.ts`, licenses)
- `demo/` – the playground: chart tools (`charts/`), datasets, example questions, and a Node
  harness (`cli.ts`, `run-questions.ts`) for driving the tools as an agent would

## Development

```bash
npm test            # vitest, runs the engine from source in Node
npm run test:parity # sh vs GNU coreutils/sed/grep/util-linux/jq (golden.json when they're absent)
npm run test:parity:record  # re-record test/parity/golden.json from the installed tools
npm run dev         # site at http://localhost:5199, playground at /playground/ (runs from source)
npm run typecheck
npm run build       # dist/
npm run test:dist   # smoke test of the built dist/node.js
```

Running from source relies on Vite: the worker uses `?url` imports for the wasm files and an
alias for DuckDB's synchronous browser build (not in its exports map); see
`demo/vite.config.ts`. The built package has neither requirement.

## Playground

`npm run dev` serves the site: a landing page at `/` and the playground at `/playground/`.
The playground follows an analysis in four steps, and each step can hand its result to the next:

- **Ask**: 20 questions, each with a reference solution: sandcast calls, then chart calls. Any
  step opens in Transform or Visualize.
- **Explore**: the full contents of a handle (click one in the Data list), as a sortable,
  filterable table or as raw text, next to the bounded `describe` view the agent gets. This is
  for the person running the playground; agents only ever see summaries and previews.
- **Transform**: run sandcast programs over the loaded handles and see exactly what the agent
  would see.
- **Visualize**: 24 agent tools modeled on d3 gallery charts (stacked, grouped and diverging
  bars, Marimekko, lines, streamgraph, index, difference, horizon, candlestick, calendar, bump,
  heatmap, histogram, box plot, beeswarm, ridgeline, scatterplot matrix, connected scatter,
  parallel coordinates, treemap, Sankey, chord and force-directed graph). Each draws a handle
  and returns an image.

Each chart tool takes a handle and column names and draws exactly one mark per row. It never
aggregates, pivots or parses: that work belongs in sandcast. When the input has the wrong
shape, the tool returns an error with a hint saying what to fix. The playground datasets
(`demo/datasets/`; see its README) are deliberately awkward: wide tables, nested JSON, text
records, coded values, locale-formatted money and unordered events. The questions are chosen
so that answering them well needs both a transformation and a chart.

The chart tools also run in Node, which is how agents dogfood them:

```bash
npm run build                                   # the harness uses dist/node.js
node demo/cli.ts tools                          # tool definitions (sandcast + charts)
node demo/cli.ts datasets                       # the dataset catalog
node demo/cli.ts -s /tmp/s1 call sandcast '{"lang":"sh","program":"ls"}'
node demo/cli.ts -s /tmp/s1 call chart_heatmap - < input.json   # writes /tmp/s1/chart-N.png
node demo/run-questions.ts /tmp/out             # run every reference solution, save the charts
```

Handles persist within a session directory, which replays its journal of sandcast calls on
each invocation. The test suite runs every reference solution and checks that no reference
chart can be drawn from a raw dataset.

## Security and license

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md). sandcast is released under
the [MIT license](LICENSE); bundled third-party licenses ship in
`dist/THIRD_PARTY_LICENSES.txt`. Release notes are in [CHANGELOG.md](CHANGELOG.md).
