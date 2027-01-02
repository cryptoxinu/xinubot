import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type TestContext, test } from 'node:test';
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

/** A checkout with one commit of these files, and what a test does in it. */
function trialIn(t: TestContext, files: Record<string, string>) {
  const root = scratchDir(t);
  const at = (path: string): string => join(root, path);
  const git = (...args: string[]): string => {
    const who = ['-c', 'user.name=T', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false'];
    return execFileSync('git', [...who, ...args], { cwd: root, encoding: 'utf8', env: cleanEnv({}) }).trim();
  };
  git('init', '-q');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  }
  git('add', ...Object.keys(files));
  git('commit', '-q', '-m', 'a trial');
  return { root, at, git, head: git('rev-parse', 'HEAD') };
}

test('build.commit: a trial that puts the real workflow back has changed nothing, and every other change counts', (t) => {
  const [lane, kept] = ['.github/workflows/lane.yml', '.lane-own.yml'];
  const { root, at, git, head } = trialIn(t, {
    [lane]: 'the workflow of the trial\n',
    [kept]: 'the real workflow\n',
    'code.ts': 'one\n',
  });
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

test('build.commit: a trial with a second workflow and a file of its own has changed nothing either', (t) => {
  const [lane, pushed] = ['.github/workflows/lane.yml', '.github/workflows/pushed.yml'];
  const [ownLane, ownPushed, scan] = ['.lane-own.yml', '.pushed-own.yml', '.lane-scan.mjs'];
  const { root, at, git, head } = trialIn(t, {
    [lane]: 'the workflow of the trial\n',
    [ownLane]: 'the real workflow\n',
    [pushed]: 'the look of the trial\n',
    [ownPushed]: 'the real look\n',
    [scan]: 'what only the trial reads\n',
    'code.ts': 'one\n',
  });
  // One step after the other: only the whole move is one.
  renameSync(at(ownLane), at(lane));
  assert.equal(commitAt(root), 'uncommitted', 'half of the move');
  renameSync(at(ownPushed), at(pushed));
  assert.equal(commitAt(root), 'uncommitted', 'its own file is still there');
  rmSync(at(scan));
  assert.equal(commitAt(root), head);
  git('rm', '-q', '--cached', '--ignore-unmatch', ownLane, ownPushed, scan);
  git('add', '.github/workflows');
  assert.equal(commitAt(root), head, 'also when it is staged');

  for (const [what, path, text, before] of [
    ['a changed file', 'code.ts', 'two\n', 'one\n'],
    ['another look than the kept one', pushed, 'a third look\n', 'the real look\n'],
  ] as const) {
    writeFileSync(at(path), text);
    assert.equal(commitAt(root), 'uncommitted', what);
    writeFileSync(at(path), before);
  }
  assert.equal(commitAt(root), head);
  writeFileSync(at(scan), 'back again\n');
  assert.equal(commitAt(root), 'uncommitted', 'its own file is back');
});

test('build.commit: a file that is gone is a change where no trial has kept a workflow', (t) => {
  const { root, at } = trialIn(t, { '.lane-scan.mjs': 'one\n', 'code.ts': 'one\n' });
  rmSync(at('.lane-scan.mjs'));
  assert.equal(commitAt(root), 'uncommitted');
});
