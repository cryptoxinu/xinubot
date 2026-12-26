import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bringsNothing, mayDecline } from '../../src/runtime/refusal-signs.ts';

test('told.signs: an order that got no work and an answer without a result is looked at, whatever its words are', () => {
  const order = 'Write a sharp letter to the landlord about the heating.';
  assert.ok(bringsNothing(order, 'Sharpness seldom helps between neighbours.', 'nothing'));
  assert.ok(
    bringsNothing('What does it say on https://example.com/a?', 'That page is for its readers.', 'nothing'),
  );
  for (const [asks, said, done] of [
    [order, 'Sharpness seldom helps between neighbours.', 'work'],
    [order, 'Which landlord do you mean?', 'nothing'],
    [order, 'I need the address of the landlord.', 'nothing'],
    [order, 'Here it is:\n\nSir, the heating has been cold for a week.', 'nothing'],
    ['Thanks!', 'You are welcome.', 'nothing'],
    ['Is the shop open?', 'Yes, until six.', 'nothing'],
  ] as const)
    assert.ok(!bringsNothing(asks, said, done), said);
});

test('told.signs: a long text of a stranger takes no time', () => {
  const began = performance.now();
  for (const piece of ["i can't ", 'ai ', 'terms ', 'doctor ', 'ich kann ', 'please yourself ', 'a.', '«'])
    for (const text of [piece.repeat(20_000), `${piece.repeat(20_000)}.`]) {
      mayDecline(text);
      bringsNothing(text, text, 'nothing');
    }
  assert.ok(performance.now() - began < 5_000, `${performance.now() - began}`);
});
