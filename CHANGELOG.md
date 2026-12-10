# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); while below 1.0, minor versions may
contain breaking changes.

## [Unreleased]

## [0.1.0] - 2026-12-09

### Added

- `sql` accepts the read-only `DESCRIBE`, `SUMMARIZE` and `SHOW` of a handle or a query, for
  column types and per-column statistics (min, max, approximate distinct count, quartiles,
  null percentage). Catalog listings such as `SHOW TABLES` are rejected with a hint to use `ls`.
- Playground: 24 chart tools modeled on the d3 gallery, 15 deliberately awkward datasets, and
  20 example questions with reference solutions, plus a Node harness for driving them as an
  agent. None of this ships in the package.
- Playground: an Inspect data tab that shows a handle's full contents as a sortable,
  filterable table or raw text, with a download, for checking what the agent can't see.

### Changed

- Text handles that aren't CSV/TSV (logs, free-text records) read in `sql` as a table with one
  column, `line`. Previously the first line was taken as a CSV header and lost.
- JSON shapes collapse objects used as maps (many keys with same-shaped values) to one entry,
  e.g. `{62 keys like "Afghanistan", "Argentina", …: {...}}`.
- Handle summaries list at most 16 columns of very wide tables.
- Table previews round floats to 6 significant digits (the handle keeps full precision), and a
  single-column preview, such as log lines, shows up to 240 characters per row instead of 48.
- The tool description covers `PIVOT`/`UNPIVOT` as top-level statements, text handles as
  `line` tables, `DESCRIBE`/`SUMMARIZE`/`SHOW`, quoting identifiers that are keywords, and
  reshaping nested JSON with jq.

## [0.0.1] - 2026-12-08

### Added

- `Sandcast` browser client: runs SQL (DuckDB), jq and a shell-style pipeline over named
  handles in a dedicated Web Worker, with per-call timeouts and automatic worker restart.
- `sandcast/node`: the same engine in-process for Node.
- `sandcastTool` (Anthropic tool definition), `formatResult` and `formatHandles` helpers.
- Self-contained package: DuckDB, jq, Apache Arrow and RE2JS are bundled with their wasm
  files; no runtime dependencies and no network access at runtime.
- `assetBaseUrl` option for serving the worker and wasm files from a static directory.
