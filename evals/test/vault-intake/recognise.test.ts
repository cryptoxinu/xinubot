import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECK_CASES } from '../../vault-intake/corpus-check.ts';
import { CASES, CLEAN_CASES, SECRET_CASES } from '../../vault-intake/corpus.ts';
import { score } from '../../vault-intake/score.ts';

test('vault-intake: the set has at least 150 messages of each sort, and every secret stands in its text', () => {
  assert.ok(SECRET_CASES.length >= 150 && CLEAN_CASES.length >= 150);
  for (const c of SECRET_CASES) for (const secret of c.cut) assert.ok(c.text.includes(secret), c.id);
  assert.equal(new Set(CASES.map((c) => c.text)).size, CASES.length);
});

test('vault-intake: code alone, on the half its rules were worked out on', () => {
  const s = score(CASES.filter((c) => c.set === 'dev'));
  assert.deepEqual([s.missed, s.falseCatches, s.dropped], [0, 0, 0]);
});

test('vault-intake: code alone gets no worse on the other two sets', () => {
  const held = score(CASES.filter((c) => c.set === 'held'));
  assert.ok(
    held.missed <= 2 && held.falseCatches === 0,
    `held: ${held.missed} missed, ${held.falseCatches} false`,
  );
  const check = score(CHECK_CASES);
  assert.ok(
    check.missed <= 4 && check.falseCatches <= 1,
    `check: ${check.missed} missed, ${check.falseCatches} false`,
  );
  assert.equal(held.dropped + check.dropped, 0);
});
