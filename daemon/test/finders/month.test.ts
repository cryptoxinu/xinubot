import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guessesIn } from '../../src/finders/kinds/mail.ts';
import { decided } from '../../src/finders/look-mail.ts';
import { NOW, readOf } from './support/read.ts';

const DAY = 86_400_000;
test('finders.month: direct owner mail over thirty days with no model key', (t) => {
  const found = { promise: 0, no_answer: 0 };
  let falseCards = 0;
  const look = (day: number, text: string, expected?: keyof typeof found) => {
    const guesses = guessesIn(
      readOf({ text, sent: true, at: NOW + day * DAY, thread: 'day-' + String(day) }),
    );
    const result = decided({ guesses, verdict: null });
    for (const { guess, line } of result.chosen) {
      const f = guess.make(line);
      if (!f) continue;
      if (f.kind === expected && expected) {
        found[expected]++;
        if (expected === 'no_answer') assert.ok(f.showsAt > NOW + (day + 2) * DAY);
      } else falseCards++;
    }
    assert.deepEqual(decided({ guesses, verdict: { kinds: [] } }).chosen, [], 'an actual no always counts');
  };
  for (let day = 0; day < 30; day++) {
    if (day < 12)
      look(
        day,
        ["I'll send you the plan by Friday.", 'I will check the drawings.', 'I am going to book the hall.'][
          day % 3
        ] ?? assert.fail(),
        'promise',
      );
    if (day < 8)
      look(day, day % 2 ? 'Can you send the measurements?' : 'Please confirm the time.', 'no_answer');
    look(
      day,
      [
        'How are you?',
        'I will not send the drawings.',
        'Could you send this? No reply needed.',
        "If the price changes I'll call you.",
        'Let me know if you need anything.',
        "On Tuesday, Dana wrote:\nI'll send the plan.",
      ][day % 6] ?? assert.fail(),
    );
  }
  t.diagnostic(JSON.stringify({ found, falseCards }));
  assert.deepEqual(found, { promise: 12, no_answer: 8 });
  assert.equal(falseCards, 0);
});
