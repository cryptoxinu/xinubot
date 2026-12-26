import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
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
  const [first] = WAITING;
  assert.ok(first !== undefined);
  assert.equal(due(WAITING, (path) => path === first.until[0]).length > 0, true);
  for (const w of WAITING)
    assert.equal(w.until.length === 0, w.lane === 'host', `${w.test} names nothing to look for`);
  assert.equal(new Set(WAITING.map((w) => `${w.test} ${w.lane} ${w.case}`)).size, WAITING.length);
});

// In the report of a run each of them is a skipped test, so that nobody takes the suite for complete.
for (const w of WAITING) {
  const why =
    w.lane === 'host' ? 'waits for the host part, with a second real account' : `waits for ${w.lane}`;
  test(`isolation.waiting: ${w.test}, ${w.case}`, { skip: notYet(why) });
}
