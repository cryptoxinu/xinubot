import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HandoffAnswer } from '@xinu/proto';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { call, cardOf, says } from '../support/fake-telegram/desk.ts';
import { textOf } from '../support/loop-lab.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import { KIM, SAM, connectTexts, drafts, given, isSent, keeps, textDesk } from '../support/text-desk.ts';

const MINUTE = 60_000;

test('daemon.text: without the right it says what is missing; with it the door code is found and one signed text goes once', async (t) => {
  const x = await textDesk(t);
  const { d, texts, phone } = x;
  const kim = texts.chat([KIM]);
  texts.says(kim, 'The door code is 4821, come up.');
  const sam = texts.chat([SAM]);
  texts.says(sam, 'Are you on your way?');

  texts.state = { reading: 'permission_missing', sending: 'cannot_read' };
  const { id } = await phone.add('apple_messages', 'personal');
  await assert.rejects(phone.check(id), /host_permission/);
  const row = await phone.view(id);
  assert.deepEqual([row?.words, row?.reason, row?.next], ['not_finished', 'host_permission', 'mac']);
  assert.deepEqual([...new Set(texts.asked)], ['state'], 'no text is read before');
  texts.state = { reading: 'ok', sending: 'ok' };
  assert.equal((await phone.check(id))['status'], 'connected');
  assert.equal((await phone.view(id))?.words, 'working');

  keeps(x, 'Kim Reed', KIM);
  const found = await given(x, 'search', { text: 'door code' });
  assert.match(found, /The door code is 4821, come up\./);
  assert.match(found, /Kim Reed/);

  const text = "I'm running late, there by eight.";
  const card = await drafts(x, id, [SAM], text);
  assert.ok(card.target.channel === 'text' && card.target.chat === sam.chat);
  assert.deepEqual([card.state, texts.taken], ['open', []], 'nothing goes before the owner has signed');
  const { actionId } = await tapSend(d, card);
  assert.deepEqual(texts.taken, [], 'and nothing while it can be undone');
  await d.waited(UNDO_MS + 500);
  await isSent(x, card);
  await d.waited(10 * MINUTE);
  assert.deepEqual(texts.taken, [{ chat: sam.chat, text: card.text, actionId }]);
  assert.ok(card.text.includes(text), card.text);

  // The right is taken away: the task that needs it waits for the owner, the rest goes on, and with it the task does too.
  texts.state = { reading: 'permission_missing', sending: 'cannot_read' };
  const search = { op: 'call', name: 'messages', operation: 'search', args: { text: 'door code' } };
  x.next.push(call('tool_call', search), says('It is 4821.'));
  const asked = await d.phone.send(await d.thread(), 'What was the door code?');
  const runId = asked['runId'] as string;
  const waits = await d.settled(runId);
  assert.ok(!['succeeded', 'failed'].includes(waits), waits);
  const now = await phone.view(id);
  assert.deepEqual([now?.words, now?.reason], ['needs_you', 'host_permission']);
  const [answer] = x.next.splice(0);
  assert.equal(await d.ask(await d.thread(), 'Are you there?'), 'succeeded');
  x.next.push(answer ?? assert.fail('it went on without the right'));
  texts.state = { reading: 'ok', sending: 'ok' };
  assert.equal((await phone.check(id))['status'], 'connected');
  assert.equal(await d.settled(runId, waits), 'succeeded');
  assert.match(textOf(d.script.seen.at(-1)), /come up/);
});

test('daemon.text_starts: a new text starts work once, and one that brings a code starts none', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  const kim = texts.chat([KIM]);
  const other = texts.chat([SAM]);
  texts.says(kim, 'This is older than the automation.');
  const account = await connectTexts(x);
  const auto = automationApp(d.phone);
  const made = await auto.put(
    automation({
      ...{ slug: 'kim', name: 'When Kim writes', prompt: 'Say in one line what Kim wants.' },
      trigger: { kind: 'message', account, filter: [{ field: 'from', op: 'equals', value: KIM }] },
    }),
  );
  if (!made.free) await auto.enable(made.ref);
  const states = (): unknown[] =>
    d.rows("SELECT state FROM occurrences WHERE automation = 'kim' ORDER BY id").map((o) => o['state']);
  const looked = (): number => texts.asked.filter((q) => q === 'new_since').length;
  const look = async (): Promise<void> => {
    const before = looked();
    await d.waited(MINUTE + 1000);
    await until('it has looked', () => looked() > before);
  };
  await look();

  texts.says(other, 'Not from Kim.');
  texts.says(kim, 'Your verification code is 482913.');
  texts.says(kim, 'My own words.', { sender: 'owner' });
  texts.says(kim, 'Dinner at six on Friday?');
  await look();
  await until('its work is over', () => {
    const now = states();
    return now.length > 0 && !now.some((s) => s === 'due' || s === 'running');
  });
  await look();
  assert.equal(states().length, 1);
  assert.ok(!d.script.seen.some((s) => JSON.stringify(s).includes('482913')), 'no model saw the code');
});

test('texts.handoff: where the Mac may not send the card says so, opens in Messages, and closes when the text stands there', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  const sam = texts.chat([SAM]);
  texts.says(sam, 'Where are you?');
  const account = await connectTexts(x);
  const card = await drafts(x, account, [SAM], 'Two streets away.');
  texts.state = { reading: 'ok', sending: 'not_proven' };
  await assert.rejects(tapSend(d, card), /permission_missing/);
  const now = () => cardOf(d, 'id = ?', card.cardId);
  assert.deepEqual([now().canSend, now().byHand], ['permission_missing', 'messages']);

  const said = await d.phone.answer(card.cardId, { action: 'handoff', rev: now().rev });
  const { handoff } = said as unknown as { handoff?: HandoffAnswer };
  const opened = handoff ?? (said as unknown as HandoffAnswer);
  assert.deepEqual([opened.participants, opened.text], [[SAM], card.text]);
  // The same words of somebody else, and other words of the owner, are no proof.
  texts.says(sam, card.text);
  texts.says(sam, 'Something else.', { sender: 'owner' });
  await d.waited(MINUTE + 1000);
  await until('it was looked', () => texts.asked.at(-1) === 'history');
  assert.equal(now().state, 'handed_off');
  texts.says(sam, card.text, { sender: 'owner' });
  await d.waited(MINUTE + 1000);
  await isSent(x, card);
  assert.deepEqual(texts.taken, [], 'the owner sent it, and nobody else');
});
