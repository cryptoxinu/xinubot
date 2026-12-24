import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { PACKAGES, partOf, runTests, selectTests } from '../../src/run-tests.ts';
import { scratchDir } from '../helpers.ts';

const GOOD = "import { test } from 'node:test'; test('a', () => {});";

test('runner: every package needs a test that ran', (t) => {
  const root = scratchDir(t);
  const put = (pkg: string, text: string): void => {
    mkdirSync(join(root, pkg, 'test/area'), { recursive: true });
    writeFileSync(join(root, pkg, 'test/area/a.test.ts'), text);
  };
  for (const p of PACKAGES) put(p, GOOD);
  const files = selectTests(root, {});
  assert.equal(files.length, PACKAGES.length);
  assert.equal(runTests(root, files, { stdio: 'ignore' }), 0);
  const useless = [
    'export {};',
    "import { test } from 'node:test'; test.skip('a', () => {});",
    "import { test } from 'node:test'; test.todo('a');",
    "import { describe } from 'node:test'; describe('a', () => {});",
  ];
  for (const text of useless) {
    put('proto', text);
    assert.equal(runTests(root, files, { stdio: 'ignore' }), 1, text);
  }
  writeFileSync(join(root, 'shared.ts'), GOOD);
  for (const text of [
    "import { test } from 'node:test'; test(import.meta.filename, () => {});",
    "import '../../../shared.ts';",
  ]) {
    put('proto', text);
    assert.equal(runTests(root, files, { stdio: 'ignore' }), 0, text);
  }
  put('proto', "import { test } from 'node:test'; test('a', () => { throw new Error('x'); });");
  assert.equal(runTests(root, files, { stdio: 'ignore' }), 1);
});

test('runner: a package or an area without a test file, and a file left behind, are failures', (t) => {
  const root = scratchDir(t);
  assert.throws(() => selectTests(root, {}), /package proto has no test/);
  assert.throws(() => selectTests(root, { area: 'none' }), /no test in the area none/);
  assert.throws(() => selectTests(root, { area: '../x' }), /not a valid area name/);
  mkdirSync(join(root, 'proto/test/area'), { recursive: true });
  const leaves =
    "import { writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; writeFileSync(tmpdir() + '/x', '');";
  writeFileSync(join(root, 'proto/test/area/a.test.ts'), `${GOOD} ${leaves}`);
  assert.equal(runTests(root, selectTests(root, { area: 'area' }), { stdio: 'ignore' }), 1);
});

test('runner: an area that ends in -long runs when it is named, and never among all the others', (t) => {
  const root = scratchDir(t);
  const put = (file: string): string => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), GOOD);
    return file;
  };
  const usual = PACKAGES.map((p) => put(`${p}/test/area/a.test.ts`)).sort();
  const long = put('proto/test/area-long/deep/a.test.ts');
  assert.deepEqual(selectTests(root, {}), usual);
  assert.deepEqual(selectTests(root, { package: 'proto' }), ['proto/test/area/a.test.ts']);
  assert.deepEqual(selectTests(root, { area: 'area' }), usual);
  assert.deepEqual(selectTests(root, { area: 'area-long' }), [long]);
});

test('runner: a name picks tests, and one that no test has fails', (t) => {
  const root = scratchDir(t);
  const file = 'proto/test/area/a.test.ts';
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(
    join(root, file),
    "import { test } from 'node:test'; test('a.good: x', () => {}); test('b.bad', () => { throw new Error(); });",
  );
  assert.equal(runTests(root, [file], { stdio: 'ignore' }), 1);
  assert.equal(runTests(root, [file], { stdio: 'ignore', name: 'a.good' }), 0);
  assert.equal(runTests(root, [file], { stdio: 'ignore', name: 'c' }), 1);
});

test('runner: the files with many sockets run after the others, one at a time, and count like them', (t) => {
  const root = scratchDir(t);
  const log = join(root, 'log.txt');
  const area = 'proto/test/area';
  mkdirSync(join(root, area), { recursive: true });
  const names = ['a', 'flood', 'port', 'stream', 'z'];
  const put = (name: string, end: string): void =>
    writeFileSync(
      join(root, area, `${name}.test.ts`),
      `import { appendFileSync } from 'node:fs'; import { test } from 'node:test';
       test('a', async () => {
         const say = (x) => appendFileSync(${JSON.stringify(log)}, '${name} ' + x + '\\n');
         say('begins'); await new Promise((r) => setTimeout(r, 300)); say('ends'); ${end}
       });`,
    );
  for (const name of names) put(name, '');
  const files = selectTests(root, { area: 'area', package: 'proto' });
  assert.equal(runTests(root, files, { stdio: 'ignore' }), 0);
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  const alone = ['flood', 'port', 'stream'];
  assert.deepEqual(
    lines.slice(4),
    alone.flatMap((n) => [`${n} begins`, `${n} ends`]),
  );
  for (const bad of ['a', 'port']) {
    put(bad, "throw new Error('on purpose');");
    assert.equal(runTests(root, files, { stdio: 'ignore' }), 1, bad);
    put(bad, '');
  }
});

test('runner: the parts together are all files, each of them once', () => {
  const files = Array.from({ length: 11 }, (_, i) => `f${i}`);
  const parts = ['1/4', '2/4', '3/4', '4/4'].map((p) => partOf(files, p));
  assert.deepEqual(parts.flat().sort(), [...files].sort());
  assert.ok(parts.every((p) => p.length === 2 || p.length === 3));
  for (const wrong of ['0/4', '5/4', '1/0', '1', 'a/b', '1/4 '])
    assert.throws(() => partOf(files, wrong), /not a valid part/, wrong);
  assert.throws(() => partOf(['a'], '2/2'), /has no test/);
});

test('runner: a file that never ends is a failure, and nothing of it is left', async (t) => {
  const root = scratchDir(t);
  const area = join(root, 'proto/test/area');
  mkdirSync(area, { recursive: true });
  const pid = join(root, 'pid');
  writeFileSync(
    join(area, 'a.test.ts'),
    `import { writeFileSync } from 'node:fs'; import { createServer } from 'node:net'; import { test } from 'node:test';
     test('a', () => { writeFileSync(${JSON.stringify(pid)}, String(process.pid)); createServer().listen(0, '127.0.0.1'); });`,
  );
  const files = selectTests(root, { area: 'area', package: 'proto' });
  assert.equal(runTests(root, files, { stdio: 'ignore', limitMs: 5000 }), 1);
  const alive = (): boolean => {
    try {
      return process.kill(Number(readFileSync(pid, 'utf8')), 0);
    } catch {
      return false;
    }
  };
  for (let i = 0; alive() && i < 100; i += 1) await new Promise((done) => setTimeout(done, 50));
  assert.equal(alive(), false);
});
