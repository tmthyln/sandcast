// Builds a self-contained dist/: every entry point is bundled with its dependencies and the wasm
// files sit next to them, so the published package has no runtime dependencies and dist/ can
// be served as-is.
//
//   dist/index.js      browser entry (`sandcast`): client + tool helpers, no dependencies
//   dist/worker.js     Web Worker: DuckDB (synchronous build), jq, engine
//   dist/node.js       Node entry (`sandcast/node`): in-process engine
//   dist/*.wasm        duckdb-mvp, duckdb-eh, jq
//   dist/types/        .d.ts files
//   dist/THIRD_PARTY_LICENSES.txt
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const nm = (p) => path.join(root, 'node_modules', p);
const require = createRequire(import.meta.url);

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

/** Swap the source-tree asset modules for their packaged versions in build/. */
const packagedAssets = {
  name: 'packaged-assets',
  setup(b) {
    b.onResolve({ filter: /^\.\/(node-)?assets\.ts$/ }, (args) =>
      args.importer.startsWith(path.join(root, 'src') + path.sep)
        ? { path: path.join(root, 'build', path.basename(args.path)) }
        : undefined);
  },
};

const common = {
  bundle: true,
  format: 'esm',
  target: 'es2022',
  legalComments: 'none', // collected in THIRD_PARTY_LICENSES.txt instead
  logLevel: 'warning',
  plugins: [packagedAssets],
  // DuckDB's browser build contains a direct eval; it isn't reachable from our code paths.
  logOverride: { 'direct-eval': 'silent' },
  metafile: true,
};

const results = await Promise.all([
  build({
    ...common,
    entryPoints: { index: 'src/index.ts' },
    outdir: dist,
    platform: 'browser',
  }),
  build({
    ...common,
    entryPoints: { worker: 'src/worker.ts' },
    outdir: dist,
    platform: 'browser',
    // The synchronous browser build isn't in @duckdb/duckdb-wasm's exports map.
    alias: { 'sandcast-duckdb-blocking': nm('@duckdb/duckdb-wasm/dist/duckdb-browser-blocking.mjs') },
  }),
  build({
    ...common,
    entryPoints: { node: 'src/node.ts' },
    outdir: dist,
    platform: 'node',
    target: 'node20',
    // DuckDB's Node build is CommonJS and requires Node built-ins.
    banner: {
      js: [
        "import { createRequire as __sandcastCreateRequire } from 'node:module';",
        "import { dirname as __sandcastDirname } from 'node:path';",
        "import { fileURLToPath as __sandcastFileURLToPath } from 'node:url';",
        'const require = __sandcastCreateRequire(import.meta.url);',
        'const __filename = __sandcastFileURLToPath(import.meta.url);',
        'const __dirname = __sandcastDirname(__filename);',
      ].join('\n'),
    },
  }),
]);

// The browser entry must still reference the worker with the literal pattern bundlers detect.
const indexPath = path.join(dist, 'index.js');
const index = readFileSync(indexPath, 'utf8');
const workerRef = /new URL\((["'])\.\/worker\.ts\1, import\.meta\.url\)/g;
if ((index.match(workerRef) ?? []).length !== 1) throw new Error('expected exactly one worker URL in dist/index.js');
writeFileSync(indexPath, index.replace(workerRef, 'new URL("./worker.js", import.meta.url)'));

// No bare imports may remain in the browser files: they must load in a browser as-is.
for (const f of ['index.js', 'worker.js']) {
  const src = readFileSync(path.join(dist, f), 'utf8');
  const bare = src.match(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'](?![./])[^"']+["']/m);
  if (bare) throw new Error(`dist/${f} has a bare import: ${bare[0]}`);
}

// Wasm files.
for (const f of ['duckdb-mvp.wasm', 'duckdb-eh.wasm']) copyFileSync(nm(`@duckdb/duckdb-wasm/dist/${f}`), path.join(dist, f));
copyFileSync(require.resolve('jq-wasm/jq.wasm'), path.join(dist, 'jq.wasm'));

// Type declarations.
execFileSync(process.execPath, [nm('typescript/bin/tsc'), '-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' });
// tsc keeps the source's `./x.ts` specifiers in declarations; point them at the emitted files, and
// make sure the public declarations reference no package that isn't installed alongside ours.
const typesDir = path.join(dist, 'types');
const reachable = new Set();
const visit = (file) => {
  if (reachable.has(file)) return;
  reachable.add(file);
  let src = readFileSync(file, 'utf8').replace(/((?:from|import\()\s*['"]\.{1,2}\/[^'"]+?)\.ts(['"])/g, '$1.js$2');
  writeFileSync(file, src);
  for (const [, spec] of src.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
    if (!spec.startsWith('.')) throw new Error(`${path.relative(root, file)} references package "${spec}"`);
    visit(path.resolve(path.dirname(file), spec.replace(/\.js$/, '.d.ts')));
  }
};
visit(path.join(typesDir, 'index.d.ts'));
visit(path.join(typesDir, 'node.d.ts'));
// Drop declarations for internal modules that no public declaration references.
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
for (const f of walk(typesDir)) if (!reachable.has(f)) rmSync(f);
for (const d of readdirSync(typesDir, { withFileTypes: true })) if (d.isDirectory() && !readdirSync(path.join(typesDir, d.name)).length) rmSync(path.join(typesDir, d.name), { recursive: true });

// Licenses of every package bundled into dist/ (taken from the bundles' inputs) or copied (wasm).
const bundled = new Set(['@duckdb/duckdb-wasm', 'jq-wasm']);
for (const r of results) {
  for (const input of Object.keys(r.metafile.inputs)) {
    const m = input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
    if (m) bundled.add(m[1]);
  }
}
let licenses = 'sandcast bundles the following third-party software.\n';
for (const name of [...bundled].sort()) {
  const dir = nm(name);
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copyright)/i.test(f)).sort();
  if (!pkg.license) throw new Error(`no license declared by ${name}`);
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  licenses += `\n${'='.repeat(78)}\n${name}@${pkg.version} (${pkg.license})${repo ? `\n${repo}` : ''}\n${'='.repeat(78)}\n`;
  if (!files.length) licenses += `\nLicensed under ${pkg.license}; the npm package ships no license file. See the repository above.\n`;
  for (const f of files) licenses += `\n${readFileSync(path.join(dir, f), 'utf8').trim()}\n`;
}
writeFileSync(path.join(dist, 'THIRD_PARTY_LICENSES.txt'), licenses);

for (const f of readdirSync(dist).sort()) {
  const p = path.join(dist, f);
  if (f !== 'types') console.log(`dist/${f}`.padEnd(36), `${(readFileSync(p).length / 1024).toFixed(0).padStart(7)} kB`);
}
