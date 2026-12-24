import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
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

test('build.browser_driver: what drives Chrome lies beside the bundle, with its licences and without its installers', async (t) => {
  const outDir = scratchDir(t);
  await buildBundles({ kind: 'release', outDir });
  const at = join(outDir, 'node_modules/playwright-core');
  const has = (name: string): boolean => existsSync(join(at, name));
  assert.deepEqual(['LICENSE', 'NOTICE', 'ThirdPartyNotices.txt'].filter(has).length, 3);
  assert.deepEqual(['bin', 'lib/vite', 'lib/xdg-open'].filter(has), []);
  const code = `const { chromium } = await import('playwright-core'); console.log(chromium.name());`;
  writeFileSync(join(outDir, 'ask.mjs'), code);
  const run = spawnSync(process.execPath, ['ask.mjs'], { cwd: outDir, encoding: 'utf8', env: cleanEnv({}) });
  assert.equal(run.stdout.trim(), 'chromium', run.stderr);
});
