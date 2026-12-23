import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { PACKAGES, runTests, selectTests } from '../../src/run-tests.ts';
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
