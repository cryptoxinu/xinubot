import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Draft } from '../../src/voices/types.ts';
import { rest } from '../support/engine-start.ts';
import { MIRA, type OutboundTest, outboundStart } from '../support/outbound-start.ts';

const TO_SEND = { intent: 'send_if_allowed', recipients: [{ handle: MIRA, kind: 'to' }] };
const runOf = (x: OutboundTest, d: Draft): unknown[] => {
  const sql = 'SELECT state, needs, wait_ref FROM runs WHERE id = ?';
  const row = x.store.readTx((r) => r.prepare(sql).get([d.runId]));
  return [row?.['state'], row?.['needs'], row?.['wait_ref']];
};
/** What the bot was told about its call. */
const told = (x: OutboundTest): string =>
  JSON.stringify(x.asked.filter((r) => r.output === undefined).at(-1)?.messages ?? '');

test('review.waits: a run that is to send waits with its card, and one that is only to write does not', async (t) => {
  const x = await outboundStart(t);
  const shown = await x.mail();
  assert.deepEqual([...x.states(shown), runOf(x, shown)[0]], ['open', null, 'open', 'succeeded']);
  const d = await x.mail({ ...TO_SEND, brief: 'the other plan' });
  assert.deepEqual(runOf(x, d), ['needs_owner', 'draft_review', d.id]);
  assert.deepEqual([x.states(d), x.service.done.length], [['open', null, 'open'], 0]);
  // An edit is no end of it, and a restart is none either.
  await x.tap(d, { action: 'edit', rev: 1, text: 'Other words.' });
  await x.crash();
  assert.equal(runOf(x, d)[0], 'needs_owner');
  await x.tap(d, { action: 'discard', rev: x.now(d).rev });
  await rest();
  assert.equal(runOf(x, d)[0], 'succeeded');
  assert.match(told(x), /The owner has put it away/);
});

test('review.private_words: what the owner writes on the card meanwhile is not told to the bot', async (t) => {
  const x = await outboundStart(t);
  const d = await x.mail(TO_SEND);
  await x.send(d, { text: 'Between us: the price is too high.' });
  await rest();
  assert.equal(runOf(x, d)[0], 'succeeded');
  assert.match(told(x), /The owner has sent it/);
  assert.ok(!told(x).includes('Between us'));
  assert.equal(x.service.done.length, 1);
});
