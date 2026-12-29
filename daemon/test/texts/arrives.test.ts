import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cardOf } from '../support/fake-telegram/desk.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import { SAM, connectTexts, drafts, isSent, textDesk } from '../support/text-desk.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

for (const end of ['sent', 'not_delivered'] as const)
  test(`daemon.text_arrives: a text that Messages keeps is not called sent, and its card ends as ${end}`, async (t) => {
    const x = await textDesk(t);
    const { d, texts } = x;
    texts.says(texts.chat([SAM]), 'Where are you?');
    const account = await connectTexts(x);
    const card = await drafts(x, account, [SAM], 'Two streets away.');
    texts.isOffline = true;
    const { actionId } = await tapSend(d, card);
    await d.waited(UNDO_MS + 500);
    const now = () => cardOf(d, 'id = ?', card.cardId);
    const notices = (code: string): string[] =>
      d
        .rows("SELECT body ->> 'text' AS text FROM cards WHERE body ->> 'code' = ?", code)
        .map((c) => String(c['text']));
    await until('it was looked for', () => texts.asked.includes('sent'));
    await until('it says so', () => notices('outcome_unknown').some((s) => /has not sent it yet/.test(s)));
    assert.equal(now().state, 'sending');
    await d.waited(10 * MINUTE);
    assert.equal(now().state, 'sending', 'time alone proves nothing');

    texts.ends(actionId, end);
    await d.waited(HOUR);
    if (end === 'sent') await isSent(x, card);
    else {
      await until('it is on its card again', () => now().state === 'open');
      assert.match(now().notSent ?? '', /was not sent\..*not delivered/);
      assert.match(notices('draft_not_sent').join(), /A message that you sent was not sent/);
    }
    await d.waited(HOUR);
    assert.equal(texts.taken.length, 1, 'nothing sends it a second time');
    const open = "SELECT id FROM cards WHERE body ->> 'code' = 'outcome_unknown' AND state = 'open'";
    assert.deepEqual(d.rows(open), []);
  });

test('daemon.text_locked: a text that is signed while the Mac is locked says that it waits, and goes once after it', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  texts.says(texts.chat([SAM]), 'Where are you?');
  const account = await connectTexts(x);
  const card = await drafts(x, account, [SAM], 'Two streets away.');
  const now = () => cardOf(d, 'id = ?', card.cardId);
  texts.state = { reading: 'ok', sending: 'host_locked' };
  await tapSend(d, card);
  assert.deepEqual([now().state, now().canSend], ['prepared', 'host_locked']);
  await d.waited(UNDO_MS + 500);
  await d.waited(10 * MINUTE);
  assert.deepEqual([now().state, now().canSend, texts.taken], ['prepared', 'host_locked', []]);
  texts.state = { reading: 'ok', sending: 'ok' };
  await d.waited(MINUTE + 1000);
  await isSent(x, card);
  assert.equal(now().canSend, undefined);
  await d.waited(HOUR);
  assert.equal(texts.taken.length, 1);
});

test('daemon.text_locked: it can be taken back while it waits, and one that waited too long comes back to the owner', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  texts.says(texts.chat([SAM]), 'Where are you?');
  const account = await connectTexts(x);
  const card = await drafts(x, account, [SAM], 'Two streets away.');
  const now = () => cardOf(d, 'id = ?', card.cardId);
  const signed = async (): Promise<string> => {
    const { actionId } = await tapSend(d, now());
    await d.waited(UNDO_MS + 500);
    await d.waited(MINUTE);
    return actionId;
  };
  await tapSend(d, card);
  // It was unlocked when the owner signed, and is locked when the time to undo is over.
  texts.state = { reading: 'ok', sending: 'host_locked' };
  await d.waited(UNDO_MS + 500);
  await until('it says so', () => now().canSend === 'host_locked');
  await d.phone.answer(card.cardId, { action: 'undo', actionId: now().actionId ?? assert.fail() });
  assert.equal(now().state, 'open');

  await signed();
  await d.waited(HOUR);
  await until('it is on its card again', () => now().state === 'open');
  assert.match(now().notSent ?? '', /stayed locked/);
  const told = d.rows("SELECT body FROM cards WHERE body ->> 'code' = 'draft_not_sent'");
  assert.match(String(told[0]?.['body']), /stayed locked/);
  texts.state = { reading: 'ok', sending: 'ok' };
  await d.waited(HOUR);
  assert.deepEqual(texts.taken, [], 'nothing goes after its approval is over');
});

test('daemon.text_service: a service that wrote from a short number is answered there', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  const service = texts.chat(['55501'], { service: 'sms' });
  texts.says(service, 'Your table is on Friday at eight. Reply C to confirm.');
  const account = await connectTexts(x);
  const thread = { channel: 'text', account, chat: service.chat };
  const card = await drafts(x, account, ['55501'], 'C', { thread });
  assert.ok(card.target.channel === 'text' && card.target.chat === service.chat);
  assert.equal(card.byHand, 'messages');
  await tapSend(d, card);
  await d.waited(UNDO_MS + 500);
  await isSent(x, card);
  assert.deepEqual(
    texts.taken.map((s) => [s.chat, s.text]),
    [[service.chat, card.text]],
  );
});
