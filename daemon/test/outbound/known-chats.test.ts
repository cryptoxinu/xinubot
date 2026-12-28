import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toldTo } from '../../src/policy/disclosure.ts';
import { DANA, OWNER } from '../support/fake-slack/index.ts';
import { LEE, connectTelegram, drafts, hears, idOf, telegramDesk } from '../support/fake-telegram/desk.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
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
  await hears(x, link, LEE, 'When are you coming?');
  const first = await drafts(x, link.id, LEE, 'Tomorrow.');
  await tapSend(d, first);
  await d.waited(UNDO_MS + 500);
  await until('the fixture took the answer', () => x.api.taken.length === 1);
  const next = await drafts(x, link.id, LEE, 'On my way.', { intent: 'send_if_allowed' });
  known(d, next.draftId, link.id, idOf(LEE));
  assert.deepEqual([next.state, x.api.taken.length], ['open', 1]);
});
