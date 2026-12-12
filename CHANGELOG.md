# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); while below 1.0, minor versions may
contain breaking changes.

## [Unreleased]

### Added

- `sh` parity tests: every case runs through sandcast and through bash with GNU coreutils, sed,
  grep, util-linux and jq, comparing output, exit status and files written. Results are
  recorded in `test/parity/golden.json`, so the tests also run where those tools are missing.
- `sh` globs (`*`, `?`, `[...]`) expand against handle names, as they would against files.
- New options: `sort -d -i -M -c -C` and real `-g`; `sed` `\U \L \u \l \E`, `0,/re/`,
  `first~step`, `addr,+N`, `addr,~N` and empty-regex reuse; `nl -b n|pRE -n -v -i`;
  `seq -s -w -f`; `tr -t` and the `cntrl print graph` classes; `wc -L`; `column` fill mode
  (`-c`, `-x`); `paste` with repeated `-`; `printf` `%o %u %x %e %g %c %b`, `*` widths and
  flags `0 + space #`; the full set of `echo -e` escapes; `ls NAME`.

### Fixed

- `sh` commands that used to give different output from the GNU tools without any error:
  `sort -o` was ignored; `sort -n` read `1e3` and `+4` as numbers; `sort -k` misplaced
  character offsets, and ignored end offsets; `tr -c SET1 X` did nothing; `tr -ds` squeezed the
  wrong set; `head -n -N` was misparsed; `tail -c +N` counted from the end; `head -c`,
  `tail -c` and `cut -b` counted characters instead of bytes; `grep -w` missed matches next to
  punctuation; `grep -o` with several `-e` returned matches out of order; `sed s/a*/x/g`
  replaced extra empty matches; `wc` column widths; `seq` decimal places; `printf` rounding (now
  half-to-even like glibc); `jq --tab` and `jq -e` exit status; `echo hi 1> f`; and an
  unterminated last line now stays unterminated through `head`, `tail`, `sed`, `rev`,
  `cat -n` and `tac`.
- Options and syntax we don't implement are now rejected with a message: `sort -R`,
  `sed -s/-z`, `grep -z`, `tr` `[c*n]` and `[=c=]`, `~`, `{a,b}`, `X=1 cmd`, `>&2`, `&>`, and
  shell keywords such as `if`, `for` and `[`.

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
