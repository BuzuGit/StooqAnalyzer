// Runs the test suite: compiles tests/ (and the lib code they import) with the
// project's own TypeScript into .test-build, then runs it with Node's built-in test
// runner. No test framework to install, and the same code paths the app ships.
//
//   npm test
import { readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.test-build');

// A stale build could run tests that no longer exist.
rmSync(out, { recursive: true, force: true });

const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const build = spawnSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.test.json')], {
  stdio: 'inherit',
});
if (build.status !== 0) process.exit(build.status ?? 1);

const testDir = join(out, 'tests');
const files = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => join(testDir, name));

const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(run.status ?? 1);
