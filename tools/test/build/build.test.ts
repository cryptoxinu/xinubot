import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildBundles } from '../../src/build.ts';
import { cleanEnv, scratchDir } from '../helpers.ts';

for (const kind of ['development', 'release'] as const) {
  test(`build.kind_is_constant: nothing outside changes a ${kind} bundle`, async (t) => {
    const outDir = scratchDir(t);
    await buildBundles({ kind, outDir });
    const other = kind === 'release' ? 'development' : 'release';
    const names = ['BUILD_KIND', '__XINU_BUILD_KIND__', 'XINU_BUILD_KIND', 'NODE_ENV'];
    const env = cleanEnv(Object.fromEntries(names.map((n) => [n, other])));
    for (const program of ['xinud', 'xinu']) {
      // A global of the same name must not count either.
      const preload = `data:text/javascript,globalThis.__XINU_BUILD_KIND__=${JSON.stringify(other)}`;
      const args = ['--import', preload, join(outDir, `${program}.mjs`), '--version'];
      const run = spawnSync(process.execPath, args, { cwd: outDir, encoding: 'utf8', env });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.split(' ')[2], kind);
    }
  });
}
