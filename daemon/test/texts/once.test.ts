import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftOnPhone, tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import { cardOf } from '../support/fake-telegram/desk.ts';
import { SAM, connectTexts, drafts, textDesk } from '../support/text-desk.ts';

// Where the daemon is killed, whether the text had left by then, and what the owner sees after the next start.
const KILLED = [
  { point: 'after_dispatch_commit', went: 0, sees: 'sending' },
  { point: 'after_effect_call', went: 1, sees: 'sent' },
] as const;
for (const { point, went, sees } of KILLED)
  test(`texts.send_once: killed at ${point}, the next daemon asks Xinu Host what became of it and sends nothing again`, async (t) => {
    const x = await textDesk(t);
    const { d, texts } = x;
    texts.says(texts.chat([SAM]), 'Six or seven?');
    const account = await connectTexts(x);
    const card = await drafts(x, account, [SAM], 'Six.');
    await d.phone.snapshot();
    const running = await d.asProcess({ XINU_FAULT: `${point}:1` });
    await tapSend(d, card);
    assert.equal((await running.ended).signal, 'SIGKILL');
    assert.equal(texts.taken.length, went);

    const before = texts.asked.length;
    await d.asProcess();
    await draftOnPhone(d, card.cardId, `that it is ${sees}`, (state) => state === sees);
    assert.ok(texts.asked.slice(before).includes('sent'), 'Xinu Host was not asked');
    assert.equal(texts.taken.length, went);
  });

test('texts.send_once: when nobody knows whether it left, it is not sent again', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  texts.says(texts.chat([SAM]), 'Six or seven?');
  const account = await connectTexts(x);
  const card = await drafts(x, account, [SAM], 'Six.');
  texts.after = 'timeout';
  const { actionId } = await tapSend(d, card);
  await d.waited(UNDO_MS + 500);
  const state = (): unknown => d.rows('SELECT state FROM actions WHERE id = ?', actionId)[0]?.['state'];
  await until('nobody knows', () => state() === 'unconfirmed');
  await d.waited(10 * 60_000);
  assert.deepEqual([state(), texts.taken.length], ['unconfirmed', 1]);
});

test('texts.membership: somebody who joined after the signature keeps the text here', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  const sam = texts.chat([SAM]);
  texts.says(sam, 'Six or seven?');
  const account = await connectTexts(x);
  const card = await drafts(x, account, [SAM], 'Six.');
  const { actionId } = await tapSend(d, card);
  sam.members.push('+12125550104');
  await d.waited(UNDO_MS + 500);
  const state = (): unknown => d.rows('SELECT state FROM actions WHERE id = ?', actionId)[0]?.['state'];
  await until('it is the draft again', () => cardOf(d, 'id = ?', card.cardId).state === 'open');
  assert.notEqual(state(), 'confirmed');
  assert.deepEqual(texts.taken, []);
});
