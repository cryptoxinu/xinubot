import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toldTo } from '../../src/policy/disclosure.ts';
import { actsOn } from '../../src/voices/owner-acts.ts';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import {
  LEE,
  SAM,
  connectTelegram,
  drafts,
  hears,
  idOf,
  telegramDesk,
} from '../support/fake-telegram/desk.ts';
import { slackDaemon } from '../support/slack-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

function known(d: WholeDaemon, draftId: string, account: string, reader: string): void {
  const store = d.host.port('drafts');
  const sources = d.store.readTx((r) => store.labelsOf(r, store.read(r, draftId)).privateSources);
  assert.ok(sources.includes(toldTo(account, [reader])), JSON.stringify(sources));
  assert.ok(!sources.includes(account));
}

test('daemon.known_slack: earlier posts belong to the conversation that saw them', async (t) => {
  const x = await slackDaemon(t);
  x.there.say('C0TEAM', OWNER, 'We are meeting tomorrow.');
  const question = x.there.say('C0TEAM', DANA, 'Where is the key?');
  const draft = await x.draft('C0TEAM', { ts: question.ts });
  known(x.d, draft.draftId, x.account, 'C0TEAM');
});

test('daemon.known_telegram: earlier words belong to this chat and the next message still needs a tap', async (t) => {
  const x = await telegramDesk(t);
  const { d } = x;
  const link = await connectTelegram(x);
  // The Bot API reports the owner's own messages as updates, separately from the receipt.
  x.api.write(link.bot, { chat: LEE, from: SAM, connection: link.connection, text: 'Tomorrow.' });
  await hears(x, link, LEE, 'When are you coming?');
  const next = await drafts(x, link.id, LEE, 'On my way.', { intent: 'send_if_allowed' });
  known(d, next.draftId, link.id, idOf(LEE));
  const store = d.host.port('drafts');
  const labels = d.store.readTx((r) => store.labelsOf(r, store.read(r, next.draftId)));
  assert.ok(labels.untrusted, 'Telegram history stays untrusted alongside the reader label');
  assert.ok(labels.privateSources.includes(`${link.id}/${idOf(LEE)}`));
  assert.deepEqual([next.state, x.api.taken.length], ['open', 0]);
});

test('daemon.telegram_name: a chat name alone is untrusted and says nothing about prior messages', async (t) => {
  const x = await telegramDesk(t);
  const { d } = x;
  const link = await connectTelegram(x);
  await hears(x, link, LEE, 'Are you coming?');
  const draft = await drafts(x, link.id, LEE, 'On my way.');
  const store = d.host.port('drafts');
  const labels = d.store.readTx((r) => store.labelsOf(r, store.read(r, draft.draftId)));
  assert.ok(labels.untrusted);
  assert.ok(labels.privateSources.includes(`${link.id}/${idOf(LEE)}`));
  assert.ok(!labels.privateSources.includes(toldTo(link.id, [idOf(LEE)])));
});

for (const [from, to] of [
  ['#team', 'C0TEAM'],
  ['C0TEAM', '#team'],
  [DANA, 'D0DANA'],
] as const)
  test(`daemon.slack_discard: a decision follows ${from} to ${to} in another chat`, async (t) => {
    const x = await slackDaemon(t);
    const { d } = x;
    const first = await x.draft(from);
    await d.phone.answer(first.cardId, { action: 'discard', rev: first.rev });
    const next = await x.draft(to);
    const drafts = d.host.port('drafts');
    const acts = d.store.readTx((r) => actsOn(r, drafts.read(r, next.draftId)));
    assert.deepEqual(
      acts.map((a) => a.draftId),
      [first.draftId],
    );
    assert.deepEqual(x.there.posted, []);
  });

test('daemon.slack_label: a named channel uses the readers of the actual post', async (t) => {
  const x = await slackDaemon(t);
  x.there.say('C0TEAM', OWNER, 'We are meeting tomorrow.');
  const draft = await x.draft('#team');
  known(x.d, draft.draftId, x.account, 'C0TEAM');
});

test('daemon.slack_alias: a reply to a named channel uses the thread conversation for prior words', async (t) => {
  const x = await slackDaemon(t);
  x.there.say('C0TEAM', OWNER, 'We are meeting tomorrow.');
  const question = x.there.say('C0TEAM', DANA, 'Where is the key?');
  const draft = await x.draft('#team', { conversation: 'C0TEAM', ts: question.ts });
  known(x.d, draft.draftId, x.account, 'C0TEAM');
});
