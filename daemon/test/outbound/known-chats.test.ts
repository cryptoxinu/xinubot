import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toldTo } from '../../src/policy/disclosure.ts';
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
  assert.deepEqual([next.state, x.api.taken.length], ['open', 0]);
});
