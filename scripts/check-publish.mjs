// Runs before `npm publish` (prepublishOnly). Refuses to publish while release files still have
// {{PLACEHOLDER}}s, the changelog has no entry for this version, or the checks fail.
// Note: `npm publish <file>.tgz` runs no scripts, so publish to public npm from the repo.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(root, f), 'utf8');
const problems = [];

for (const f of ['package.json', 'LICENSE', 'README.md', 'SECURITY.md', 'CHANGELOG.md']) {
  if (!existsSync(path.join(root, f))) { problems.push(`${f} is missing`); continue; }
  for (const m of new Set(read(f).match(/\{\{[A-Z_]+\}\}/g) ?? [])) problems.push(`${f}: fill in ${m}`);
}

const pkg = JSON.parse(read('package.json'));
if (!new RegExp(`^## \\[${pkg.version.replace(/\./g, '\\.')}\\] - \\d{4}-\\d{2}-\\d{2}$`, 'm').test(read('CHANGELOG.md'))) {
  problems.push(`CHANGELOG.md: add a "## [${pkg.version}] - YYYY-MM-DD" entry`);
}

if (problems.length) {
  console.error(`Not ready to publish ${pkg.name}@${pkg.version}:\n` + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
for (const script of ['typecheck', 'test']) execFileSync(npm, ['run', '-s', script], { cwd: root, stdio: 'inherit' });
console.log(`${pkg.name}@${pkg.version} is ready to publish (prepack builds dist/ next).`);
