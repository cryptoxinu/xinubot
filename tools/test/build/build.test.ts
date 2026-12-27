import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { FILES, buildBundles, commitAt, releaseFiles } from '../../src/build.ts';
import { filesIn } from '../../src/host-contents.ts';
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

test('build.browser_driver: what drives Chrome lies beside the bundle, with its licences and without its installers', async (t) => {
  const outDir = scratchDir(t);
  await buildBundles({ kind: 'release', outDir });
  // What the app is held against is told without a build, and it is what a build writes.
  assert.deepEqual(releaseFiles(), filesIn(outDir));
  const at = join(outDir, 'node_modules/playwright-core');
  const has = (name: string): boolean => existsSync(join(at, name));
  assert.deepEqual(['LICENSE', 'NOTICE', 'ThirdPartyNotices.txt'].filter(has).length, 3);
  assert.deepEqual(['bin', 'lib/vite', 'lib/xdg-open'].filter(has), []);
  const code = `const { chromium } = await import('playwright-core'); console.log(chromium.name());`;
  writeFileSync(join(outDir, 'ask.mjs'), code);
  const run = spawnSync(process.execPath, ['ask.mjs'], { cwd: outDir, encoding: 'utf8', env: cleanEnv({}) });
  assert.equal(run.stdout.trim(), 'chromium', run.stderr);
});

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

test('build.commit: a trial that puts the real workflow back has changed nothing, and every other change counts', (t) => {
  const root = scratchDir(t);
  const [lane, kept] = ['.github/workflows/lane.yml', '.lane-own.yml'];
  const at = (path: string): string => join(root, path);
  const git = (...args: string[]): string => {
    const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false'];
    return execFileSync('git', [...who, ...args], { cwd: root, encoding: 'utf8', env: cleanEnv({}) }).trim();
  };
  git('init', '-q');
  mkdirSync(dirname(at(lane)), { recursive: true });
  writeFileSync(at(lane), 'the workflow of the trial\n');
  writeFileSync(at(kept), 'the real workflow\n');
  writeFileSync(at('code.ts'), 'one\n');
  git('add', lane, kept, 'code.ts');
  git('commit', '-q', '-m', 'a trial');
  const head = git('rev-parse', 'HEAD');
  assert.equal(commitAt(root), head);

  // As the trial does before its first command.
  renameSync(at(kept), at(lane));
  assert.equal(commitAt(root), head);

  for (const [what, path, text, before] of [
    ['a changed file', 'code.ts', 'two\n', 'one\n'],
    ['another workflow than the kept one', lane, 'a third workflow\n', 'the real workflow\n'],
  ] as const) {
    writeFileSync(at(path), text);
    assert.equal(commitAt(root), 'uncommitted', what);
    writeFileSync(at(path), before);
  }
  assert.equal(commitAt(root), head);
  writeFileSync(at('new.ts'), 'three\n');
  assert.equal(commitAt(root), 'uncommitted', 'a new file');
  git('add', 'new.ts');
  assert.equal(commitAt(root), 'uncommitted', 'a new file that is staged');
});
