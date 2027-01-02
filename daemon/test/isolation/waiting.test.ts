import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PROVEN, type Proof } from './support/elsewhere.ts';
import { WAITING, type Waiting } from './support/waiting.ts';
import { notYet } from '../../../tools/src/skips.ts';

const ROOT = join(import.meta.dirname, '../../..');

/** The rows whose lane has begun to build what they wait for. */
const due = (rows: readonly Waiting[], there: (path: string) => boolean): string[] =>
  rows.flatMap((w) =>
    w.until.filter(there).map((path) => `${w.test}, ${w.case}: ${w.lane} has built ${path}`),
  );

test('isolation.waiting: no row waits for something that is there', () => {
  assert.deepEqual(
    due(WAITING, (path) => existsSync(join(ROOT, path))),
    [],
    'write the case and take its row away',
  );
});

test('isolation.waiting: a row is due as soon as its lane has built it, and a case waits once', () => {
  const row = { test: 'ST-160', case: 'a case', lane: 'L70a', until: ['daemon/src/new'] };
  assert.equal(due([row], (path) => path === 'daemon/src/new').length, 1);
  assert.equal(due([row], () => false).length, 0);
  for (const w of WAITING)
    assert.equal(w.until.length === 0, w.lane === 'host', `${w.test} names nothing to look for`);
  assert.equal(new Set(WAITING.map((w) => `${w.test} ${w.lane} ${w.case}`)).size, WAITING.length);
});

const missing = (all: readonly Proof[], textOf: (file: string) => string): string[] =>
  all.flatMap(({ file, names }) =>
    names
      .filter((name) => !testsIn(file, textOf(file)).some((n) => n.includes(name)))
      .map((n) => `${file}: ${n}`),
  );
/** The names of the tests in a file: a word in a comment proves nothing. */
const testsIn = (file: string, text: string): string[] => {
  const found = file.endsWith('.swift')
    ? text.matchAll(/@Test\s*(?:\(\s*"([^"]*)"|[^{]*?func (\w+))/g)
    : text.matchAll(/(?:^test|t\.test)\(\s*(['`])(.*?)\1,/gm);
  return [...found].map((m) => m[2] ?? m[1] ?? '');
};

test('isolation.elsewhere: each case from ST-160 to ST-179 has a test that is there, or waits for a host', () => {
  const text = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
  assert.deepEqual(missing(Object.values(PROVEN).flat(), text), []);
  const all = Array.from({ length: 20 }, (_, n) => `ST-${160 + n}`);
  const waits = new Set(WAITING.map((w) => w.test));
  assert.deepEqual(
    all.filter((id) => PROVEN[id] === undefined && !waits.has(id)),
    [],
  );
});

test('isolation.elsewhere: a test that is gone, or only spoken of, is missed', () => {
  const proof = [{ file: 'a.test.ts', names: ['one.kept', 'two.gone'] }];
  assert.deepEqual(
    missing(proof, () => "// two.gone\ntest('one.kept: it is there', () => {});"),
    ['a.test.ts: two.gone'],
  );
  const swift = [{ file: 'A.swift', names: ['kept', 'gone'] }];
  assert.deepEqual(
    missing(swift, () => '// gone\n  @Test func kept() {}'),
    ['A.swift: gone'],
  );
});

// In the report of a run each of them is a skipped test, so that nobody takes the suite for complete.
for (const w of WAITING) {
  const why =
    w.lane === 'host' ? 'waits for the host part, with a second real account' : `waits for ${w.lane}`;
  test(`isolation.waiting: ${w.test}, ${w.case}`, { skip: notYet(why) });
}
