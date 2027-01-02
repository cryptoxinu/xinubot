/**
 * The decision the plan lane makes before it starts: whether to run L05's compactor on the daemon's canonical history
 * so the child's handover carries a summarized opening rather than a raw char-cut. Before LN-27 the only trigger was
 * the between-turns token budget (N25/LN-17); now a history that is under that budget but whose handover would be
 * char-cut (120k) triggers it too, so the opening is summarized instead of silently truncated.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Entry, textPart, tokensOf, userEntry } from '../../src/runtime/history.ts';
import { needsPlanCompaction } from '../../src/runtime/plan-compaction.ts';
import { HOME } from '../support/fake-runtime-deps.ts';
import { filler } from '../support/loop-lab.ts';

const noteOf = (): undefined => undefined;
const LIMITS = { betweenTurns: 40_000 };

// N25/LN-17 (unchanged): a history over the token budget is compacted, whatever the char budget.
test('plan-compaction: a history over the token budget needs compaction', () => {
  const long: Entry[] = [userEntry(textPart('owner', filler(50_000, 'q'), HOME))];
  assert.ok(tokensOf(long) > LIMITS.betweenTurns, 'the history is genuinely over the token budget');
  assert.equal(needsPlanCompaction(long, LIMITS, { now: 0, maxChars: 10_000_000, noteOf }), true);
});

// LN-27: a history UNDER the token budget but whose handover would be char-cut still needs compaction — this is the
// case the fix adds. Before the fix the token-only gate returned false here, so the opening reached the child raw-cut.
test('LN-27: a history under the token budget but char-cut still needs compaction', () => {
  const cut: Entry[] = [];
  for (let i = 0; i < 20; i++) cut.push(userEntry(textPart('owner', `turn ${i}: ${'x'.repeat(400)}`, HOME)));
  assert.ok(tokensOf(cut) < LIMITS.betweenTurns, 'the history is under the token budget');
  assert.equal(
    needsPlanCompaction(cut, LIMITS, { now: 0, maxChars: 2_000, noteOf }),
    true,
    'the handover would be char-cut, so the opening must be compacted first',
  );
});

// LN-27 control: a small history under both budgets is left alone — no needless compaction.
test('plan-compaction: a history under both budgets needs no compaction', () => {
  const small: Entry[] = [userEntry(textPart('owner', 'hello', HOME))];
  assert.equal(needsPlanCompaction(small, LIMITS, { now: 0, maxChars: 100_000, noteOf }), false);
});
