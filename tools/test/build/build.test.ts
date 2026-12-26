import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { FILES, buildBundles } from '../../src/build.ts';
import { ROOT } from '../../src/lib.ts';
import { cleanEnv, scratchDir } from '../helpers.ts';

for (const kind of ['development', 'release'] as const) {
  test(`build.kind_is_constant: nothing outside changes a ${kind} bundle`, async (t) => {
    const outDir = scratchDir(t);
    await buildBundles({ kind, outDir });
    // The day of the commit is in it, or that there is none.
    assert.doesNotMatch(readFileSync(join(outDir, 'xinud.mjs'), 'utf8'), /__XINU_BUILT_AT__/);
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

test('build.own_files: each text that a program reads beside itself is in the bundle, and it is its own', () => {
  const names = FILES.map(([, name]) => basename(name));
  assert.deepEqual(names, [...new Set(names)]);
  const listed = new Set(FILES.map(([from, name]) => join(from, name)));
  const read = globSync('{daemon,cli}/src/**/*.ts', { cwd: ROOT }).flatMap((path) =>
    [
      ...readFileSync(join(ROOT, path), 'utf8').matchAll(
        /import\.meta\.dirname, '([\w-]+\.(?:md|yaml|json))'/gu,
      ),
    ].map(([, name = '']) => join(dirname(path), name)),
  );
  assert.ok(read.length >= 6, 'this finds what it looks for');
  assert.deepEqual(
    read.filter((path) => !listed.has(path)),
    [],
  );
});
