import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject, MandateOffer } from '@xinu/proto';
import { finds, says } from '../kept/talk.ts';
import { ANN, DANA } from '../support/fake-slack/index.ts';
import {
  LEE,
  call,
  connectTelegram,
  hears,
  idOf,
  telegramDesk,
  writes,
} from '../support/fake-telegram/desk.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { slackDaemon } from '../support/slack-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

async function ask({ d, next }: { d: WholeDaemon; next: Turn[] }, thread: JsonObject): Promise<MandateOffer> {
  next.push(
    finds('keep_answering', 'start', { aim: 'Tell them when the plan comes', thread }),
    says('Here is the sheet.'),
  );
  const id = await d.thread();
  await d.ask(id, 'Answer in that conversation for me.');
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'mandate' AND thread_id = ?", id);
  assert.ok(card, d.lines.slice(-10).join(''));
  const { offers } = JSON.parse(String(card['body'])) as { offers: MandateOffer[] };
  return offers[0] ?? assert.fail('nothing to sign');
}

test('answers.slack: two threads in one channel stay signed at once', async (t) => {
  const x = await slackDaemon(t, { answersAlone: true });
  const { d, account } = x;
  await x.mayPost();
  assert.equal(await d.host.need('answering'), 'ready');
  const app = mandateApp(d, d.phone);
  const conversation = 'C0TEAM';
  const offers: MandateOffer[] = [];
  for (const minutes of [2, 1]) {
    const { ts } = x.there.say(conversation, DANA, 'When does it come?', {
      at: d.host.clock.now() - minutes * 60_000,
    });
    offers.push(await ask(x, { channel: 'slack', account, conversation, ts, threadTs: ts }));
  }
  for (const offer of offers) await app.confirm(app.sign(offer));
  assert.equal(d.rows("SELECT slug FROM automations WHERE slug GLOB 'answers-*' AND enabled = 1").length, 2);
  assert.equal(d.rows("SELECT id FROM mandates WHERE state = 'in_force'").length, 2);
});

test('answers.telegram: signing for the chat starts work and each text still needs a tap', async (t) => {
  const x = await telegramDesk(t, { answersAlone: true });
  const { d, api } = x;
  const link = await connectTelegram(x);
  const account = link.id;
  assert.equal(await d.host.need('answering'), 'ready');
  await hears(x, link, LEE, 'When does the plan come?');
  const chat = idOf(LEE);
  const offer = await ask(x, { channel: 'text', account, chat });
  assert.deepEqual(offer.terms[0]?.grant.subject, { kind: 'conversation', account, conversation: chat });
  x.next.push(
    call('draft_message', {
      op: 'draft',
      channel: 'text',
      recipients: [{ handle: chat }],
      brief: 'the plan comes tomorrow',
      intent: 'send_if_allowed',
    }),
    writes('The plan comes tomorrow.'),
    says('Done.'),
  );
  const app = mandateApp(d, d.phone);
  await app.confirm(app.sign(offer));
  await until(
    'the answer is ready',
    () => d.rows("SELECT 1 FROM cards WHERE kind = 'draft' AND state = 'open'").length === 1,
  );
  await d.waited(60_000);
  assert.equal(api.taken.length, 0);
  assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'draft' AND state = 'open'").length, 1);
});

test('answers.members: a newcomer suspends both thread grants and the owner hears about it once', async (t) => {
  const x = await slackDaemon(t, { answersAlone: true });
  const { d, account, there } = x;
  await x.mayPost();
  assert.equal(await d.host.need('answering'), 'ready');
  const app = mandateApp(d, d.phone);
  const conversation = 'C0TEAM';
  const offers: MandateOffer[] = [];
  for (const minutes of [2, 1]) {
    const { ts } = there.say(conversation, DANA, 'When does it come?', {
      at: d.host.clock.now() - minutes * 60_000,
    });
    offers.push(await ask(x, { channel: 'slack', account, conversation, ts, threadTs: ts }));
  }
  for (const offer of offers) await app.confirm(app.sign(offer));
  const room = there.rooms.get(conversation) ?? assert.fail('no room');
  room.members.push(ANN);
  const { targets } = d.host.port('slack');
  for (let n = 0; n < 2; n++)
    await targets.build({ id: account, kind: 'slack', label: 'Acorn' }, [
      { kind: 'to', handle: conversation },
    ]);
  assert.equal(
    d.rows("SELECT id FROM grants WHERE state='suspended' AND state_reason='audience_changed'").length,
    2,
  );
  const notices = x.notices('slack_audience_changed');
  assert.equal(notices.length, 1);
  assert.match(notices[0] ?? '', /Ann.*joined/);
  assert.deepEqual(there.posted, []);
});
