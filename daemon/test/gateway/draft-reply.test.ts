import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { DigestItem } from '@xinu/proto';
import { refText, threadOfRef } from '../../src/connectors/mail/waiting.ts';
import { onCardAnswer, registerAnswerRef } from '../../src/gateway/mount.ts';
import { REPLY, type StartReply, digestAnswer } from '../../src/scheduler/brief.ts';
import { registerDigestThread } from '../../src/tools/core-tools.ts';
import { digest, putCard } from '../support/cards.ts';
import { paired } from '../support/paired.ts';

const MAIL = { account: `acc_${'7'.padStart(26, '0')}`, threadId: 'th/1%2F', messageId: 'm%1/2' };
const item = (o: Partial<DigestItem>): Partial<DigestItem> => ({
  ...{ actions: ['open', 'draft_reply', 'dismiss'], source: { kind: 'mail', ref: refText(MAIL) } },
  ...o,
});

test('draft_reply.ref: a card names a mail by one text, and exactly that mail comes back from it', () => {
  assert.deepEqual(threadOfRef(refText(MAIL)), { channel: 'mail', ...MAIL });
  for (const wrong of [
    '',
    'acc_1/a/b',
    `${MAIL.account}/a`,
    `${MAIL.account}/a//`,
    `${MAIL.account}/a/b/c`,
    'x/a/b',
  ])
    assert.equal(threadOfRef(wrong), null, wrong);
});

/** A phone, and the way out as it stands in for L13b's. */
async function rig(t: TestContext, o: { there?: boolean } = {}) {
  const started: Parameters<StartReply>[1][] = [];
  const start: StartReply = (_t, i) => {
    started.push(i);
    return { threadId: `th_reply_${String(started.length)}`, runId: 'run_1' };
  };
  const { g, phone } = await paired(t, {
    wire: () => {
      onCardAnswer('digest', digestAnswer({ start: () => (o.there === false ? null : start) }));
      registerAnswerRef(REPLY, (_t, threadId) => ({ threadId }));
      registerDigestThread('mail', threadOfRef);
    },
  });
  /** A card with these items, in a chat of its own. */
  const put = (...items: Partial<DigestItem>[]) => {
    const thread = g.thread();
    const card = digest(...items.map((_, i) => `mail-${String(i + 1)}`));
    if (card.kind !== 'digest') throw new Error('no digest');
    const all = card.body.items.map((there, i) => ({ ...there, ...items[i] }));
    const id = putCard(g, thread, { ...card, body: { ...card.body, items: all } });
    const [row] = g.rows('SELECT bot, space FROM threads WHERE id = ?', thread);
    return { id, bot: row?.['bot'], space: row?.['space'] };
  };
  const state = (id: string) => g.rows('SELECT state FROM cards WHERE id = ?', id)[0]?.['state'];
  return { phone, started, put, state };
}

test('draft_reply.starts: one tap begins one chat with the bot of the card, about that mail alone', async (t) => {
  const { phone, started, put, state } = await rig(t);
  const card = put(item({}), item({ source: { kind: 'mail', ref: refText({ ...MAIL, messageId: 'm2' }) } }));
  const tap = { item: 'mail-1', action: 'draft_reply' };
  assert.deepEqual(await phone.answer(card.id, tap, 'op-reply'), { threadId: 'th_reply_1' });
  assert.deepEqual(
    await phone.answer(card.id, tap, 'op-reply'),
    { threadId: 'th_reply_1' },
    'the same tap again',
  );
  await assert.rejects(phone.answer(card.id, tap), { code: 'conflict' }, 'the item is done');
  const { bot, space } = card;
  assert.deepEqual(started, [{ bot, space, item: { channel: 'mail', ...MAIL }, deviceId: phone.id }]);
  assert.equal(state(card.id), 'open', 'the other one still waits');
  await phone.answer(card.id, { item: 'mail-2', action: 'draft_reply' });
  assert.deepEqual([state(card.id), started.length], ['resolved', 2]);
});

test('draft_reply.morning: from the morning card it is the bot that has gathered the item', async (t) => {
  const { phone, started, put } = await rig(t);
  const gathered = put(item({}));
  const morning = put(item({ id: `${gathered.id}/mail-1` }), item({ id: 'card_gone/mail-1' }));
  await phone.answer(morning.id, { item: `${gathered.id}/mail-1`, action: 'draft_reply' });
  const [one] = started;
  assert.deepEqual([one?.bot, one?.space], [gathered.bot, gathered.space]);
  await assert.rejects(phone.answer(morning.id, { item: 'card_gone/mail-1', action: 'draft_reply' }), {
    code: 'not_found',
  });
  assert.equal(started.length, 1);
});

test('draft_reply.refused: what cannot be answered begins nothing and stays open', async (t) => {
  const { phone, started, put, state } = await rig(t);
  const wrong = [
    item({ actions: ['open', 'dismiss'] }),
    item({ source: { kind: 'mail', ref: 'https://other.example/1' } }),
    item({ source: { kind: 'calendar', ref: refText(MAIL) } }),
  ];
  for (const i of wrong) {
    const card = put(i);
    await assert.rejects(phone.answer(card.id, { item: 'mail-1', action: 'draft_reply' }), {
      code: 'invalid_argument',
    });
    assert.equal(state(card.id), 'open');
  }
  assert.equal(started.length, 0);
  const bare = await rig(t, { there: false });
  const card = bare.put(item({}));
  await assert.rejects(bare.phone.answer(card.id, { item: 'mail-1', action: 'draft_reply' }), {
    code: 'unsupported',
  });
  assert.equal(bare.state(card.id), 'open');
});
