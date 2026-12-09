# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); while below 1.0, minor versions may
contain breaking changes.

## [Unreleased]

### Added

- `sql` accepts the read-only `DESCRIBE`, `SUMMARIZE` and `SHOW` of a handle or a query, for
  column types and per-column statistics (min, max, approximate distinct count, quartiles,
  null percentage). Catalog listings such as `SHOW TABLES` are rejected with a hint to use `ls`.

## [0.0.1] - 2026-12-08

### Added

- `Sandcast` browser client: runs SQL (DuckDB), jq and a shell-style pipeline over named
  handles in a dedicated Web Worker, with per-call timeouts and automatic worker restart.
- `sandcast/node`: the same engine in-process for Node.
- `sandcastTool` (Anthropic tool definition), `formatResult` and `formatHandles` helpers.
- Self-contained package: DuckDB, jq, Apache Arrow and RE2JS are bundled with their wasm
  files; no runtime dependencies and no network access at runtime.
- `assetBaseUrl` option for serving the worker and wasm files from a static directory.
