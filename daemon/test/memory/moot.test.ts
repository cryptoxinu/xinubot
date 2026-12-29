import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onQuestion } from '../../src/gateway/asked.ts';
import { MEMORY } from '../../src/memory/pass/apply.ts';
import { whyMoot } from '../../src/memory/pass/moot.ts';
import { registeringAs } from '../../src/registry.ts';
import { questionsOf } from '../support/asked.ts';
import { asksToReplace, captureLab, isOver, item, row } from '../support/capture-lab.ts';

const CHANGED = 'What I know of that has changed since, so I changed nothing.';

test('memory.moot: a question of the memory stands while its row does, and then ends or says why', async (t) => {
  const s = captureLab(t);
  registeringAs('test', () => {
    onQuestion(MEMORY, { over: (r, { cardId, answer }) => whyMoot(r, cardId, answer) });
  });
  const q = questionsOf(() => s.store);
  const clean = s.chat();
  const says = async (value: string, updates: string | null = null): Promise<void> => {
    s.writer = () => [item({ predicate: 'dentist', value, updates })];
    await s.say(clean, `My dentist is ${value}`);
  };
  const outside = s.chat({ labels: { untrusted: true } });
  const replacement = (): string => {
    const [there] = s.facts('valid_to IS NULL');
    return asksToReplace(s, outside, there ?? assert.fail('nothing is known'), 'Dr Orr');
  };
  const why = (id: string, answer?: string): string | null => s.store.readTx((r) => whyMoot(r, id, answer));
  const change = async (id: string, before: string, after: string) => {
    assert.equal(why(id, 'Replace'), null);
    s.settles = (_, words) => isOver(words);
    await says(after, row(before));
    assert.deepEqual(
      s.facts('valid_to IS NULL').map((f) => f.value),
      [after],
    );
  };
  await says('Dr Pell');
  const first = replacement();
  s.clock.set(20 * 86_400_000);
  assert.deepEqual(q.upkeep(), ['open']);
  assert.deepEqual([why(first), why(first, 'Replace')], [null, null]);

  await change(first, 'Dr Pell', 'Dr Moss');
  assert.deepEqual([why(first), why(first, 'Replace'), why(first, 'Leave it')], [CHANGED, CHANGED, null]);
  assert.deepEqual(q.upkeep(), ['superseded']);

  const second = replacement();
  await change(second, 'Dr Moss', 'Dr Lund');
  q.answer('Replace', undefined, second);
  assert.equal(q.said(), CHANGED);
  assert.deepEqual(q.states(), ['superseded', 'resolved']);
});
