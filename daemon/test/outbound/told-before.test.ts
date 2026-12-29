import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toldTo } from '../../src/policy/disclosure.ts';
import type { Draft } from '../../src/voices/types.ts';
import { IF_ALLOWED, again, answer, codeOf, uses, withThread } from '../support/if-allowed.ts';
import { MIRA, type OutboundTest, toMira } from '../support/outbound-start.ts';

/*
 * A draft is written with the owner's last messages to exactly those who get it. Telling them the same again tells nobody
 * anything, and with one reader more it does (rule 31, CHANGES 1408).
 */

const ANN = 'ann@holt.example';
const TOLD = 'The hall is free on Thursday, and I will meet you there at nine.';
const { account } = toMira;
const sourcesOf = (x: OutboundTest, d: Draft): string[] =>
  x.store.readTx((r) => x.port('drafts').labelsOf(r, x.now(d))).privateSources.toSorted();
const isTold = (x: OutboundTest, d: Draft): boolean => sourcesOf(x, d).includes(toldTo(account, [MIRA]));

test('told_before.goes: what the owner wrote to them before keeps no answer at home', async (t) => {
  const { x, thread } = await withThread(t);
  x.channel.own.set(MIRA, [TOLD]);
  const d = await answer(x, thread);
  assert.deepEqual(sourcesOf(x, d), [`${account}/c1`, toldTo(account, [MIRA]), 'voice:work-partner']);
  assert.deepEqual([...x.states(d), uses(x)], ['sent', 'confirmed', 'resolved', 1]);
});

/** Mira has a mail of her own in this chat, and then the bot answers her and Ann there. */
async function toBoth(t: Parameters<typeof withThread>[0], told: string[]): Promise<[OutboundTest, Draft]> {
  const { x, thread } = await withThread(t, [ANN]);
  x.person({ name: 'Ann Lee', handles: [ANN], audience: 'customer' });
  x.channel.own.set(MIRA, told);
  const chat = x.chat({ space: 'work' });
  const first = await x.draft({ ...IF_ALLOWED, intent: 'review' }, { thread: chat });
  assert.equal(isTold(x, first), told.length > 0);
  const recipients = [MIRA, ANN].map((handle) => ({ handle, kind: 'to' }));
  const d = await x.mail({ ...IF_ALLOWED, subject: undefined, thread, recipients }, { thread: chat });
  return [x, d];
}
test('told_before.one_more: once the chat holds what one of them was told, an answer to both asks', async (t) => {
  const [x, d] = await toBoth(t, [TOLD]);
  assert.ok(isTold(x, d));
  assert.deepEqual([...x.states(d), x.service.done.length, uses(x)], ['open', null, 'open', 0, 0]);
  assert.match(x.card(d).body.notSent ?? '', /This could tell others something private\./);
  assert.equal(codeOf(await again(x, d)), 'needs_approval');
});
test('told_before.one_more: with nothing told to one of them alone the same answer goes', async (t) => {
  const [x, d] = await toBoth(t, []);
  assert.deepEqual([...x.states(d), uses(x)], ['sent', 'confirmed', 'resolved', 1]);
});
