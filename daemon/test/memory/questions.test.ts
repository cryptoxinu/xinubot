import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { type CaptureLab, asksToReplace, captureLab, item, row } from '../support/capture-lab.ts';

const dentist =
  (value: string, updates: string | null = null) =>
  () => [item({ predicate: 'dentist', value, updates })];
const known = (s: CaptureLab): string[] => s.facts('valid_to IS NULL').map((f) => f.value);
/** The owner has said one name, and a card of before asks whether another one takes its place. */
async function doubted(t: TestContext) {
  const s = captureLab(t);
  const clean = s.chat();
  s.writer = dentist('Dr Pell');
  await s.say(clean, 'My dentist is Dr Pell');
  const [there] = s.facts();
  const outside = s.chat({ labels: { untrusted: true } });
  const asks = (): string => asksToReplace(s, outside, there ?? assert.fail('nothing is known'), 'Dr Orr');
  asks();
  assert.deepEqual([known(s), s.cards().length], [['Dr Pell'], 1]);
  return { s, clean, asks };
}

test('memory.question: the same thing asked twice is one open card, and its answer counts', async (t) => {
  const { s, asks } = await doubted(t);
  asks();
  assert.deepEqual(
    s.cards().map((c) => c.state),
    ['superseded', 'open'],
  );
  await s.tap(s.cards().at(-1)?.id ?? '', 'Replace');
  assert.deepEqual(known(s), ['Dr Orr']);
});

test('memory.question: a late "Replace" does not put away what the owner has said since', async (t) => {
  const { s, clean } = await doubted(t);
  s.writer = dentist('Dr Moss', row('Dr Pell'));
  await s.say(clean, 'My dentist is Dr Moss now, no longer Dr Pell');
  // A dentist is a health fact. Only the owner's answer to the newer question ends the old one.
  assert.deepEqual(known(s), ['Dr Pell', 'Dr Moss']);
  const [earlier, change] = s.cards();
  assert.ok(earlier && change);
  const yes = (change.body['options'] as string[]).find((option) => option.startsWith('Yes, '));
  assert.ok(yes);
  await s.tap(change.id, yes);
  assert.deepEqual(known(s), ['Dr Moss']);
  await s.tap(earlier.id, 'Replace');
  assert.deepEqual(known(s), ['Dr Moss']);
});
