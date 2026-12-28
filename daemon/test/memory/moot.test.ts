import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onQuestion } from '../../src/gateway/asked.ts';
import { MEMORY } from '../../src/memory/pass/apply.ts';
import { whyMoot } from '../../src/memory/pass/moot.ts';
import { registeringAs } from '../../src/registry.ts';
import { questionsOf } from '../support/asked.ts';
import { captureLab, item, row } from '../support/capture-lab.ts';

const CHANGED = 'What I know of that has changed since, so I changed nothing.';

test('memory.moot: a question of the memory stands while its row does, and then ends or says why', async (t) => {
  const s = captureLab(t);
  registeringAs('test', () => {
    onQuestion(MEMORY, { over: (r, { cardId, answer }) => whyMoot(r, cardId, answer) });
  });
  const q = questionsOf(() => s.store);
  const clean = s.chat();
  const says = async (value: string, updates: string | null = null, threadId = clean): Promise<void> => {
    s.writer = () => [item({ predicate: 'dentist', value, updates })];
    await s.say(threadId, `My dentist is ${value}`);
  };
  const outside = s.chat({ labels: { untrusted: true } });
  await says('Dr Pell');
  await says('Dr Orr', null, outside);
  s.clock.set(20 * 86_400_000);
  assert.deepEqual(q.upkeep(), ['open']);
  const why = (answer?: string): string | null =>
    s.store.readTx((r) => whyMoot(r, s.cards().at(-1)?.id ?? '', answer));
  assert.deepEqual([why(), why('Replace')], [null, null]);

  await says('Dr Moss', row('Dr Pell'));
  const leave = (s.cards()[0]?.body['options'] as string[]).find((o) => o !== 'Replace');
  assert.deepEqual([why(), why('Replace'), why(leave)], [CHANGED, CHANGED, null]);
  assert.deepEqual(q.upkeep(), ['superseded']);

  await says('Dr Orr', null, outside);
  await says('Dr Lund', row('Dr Moss'));
  q.answer('Replace');
  assert.equal(q.said(), CHANGED);
});
