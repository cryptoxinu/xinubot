import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftCard } from '@xinu/proto';
import { type Shown, cardOf } from '../support/fake-telegram/desk.ts';
import { tapSend } from '../support/mail-daemon.ts';
import { UNDO_MS } from '../support/mail-desk.ts';
import { until } from '../support/model-lab.ts';
import { SAM, connectTexts, drafts, isSent, textDesk } from '../support/text-desk.ts';

test('daemon.text_who_writes: asked whether a bot writes, the owner answers, and what waited goes once after it, each signed', async (t) => {
  const x = await textDesk(t);
  const { d, texts } = x;
  const sam = texts.chat([SAM]);
  texts.says(sam, 'Am I talking to a bot?');
  const account = await connectTexts(x);
  // The bot names no conversation, and what Sam wrote is found all the same.
  const card = await drafts(x, account, [SAM], 'The table is booked for eight.', {
    intent: 'send_if_allowed',
  });
  assert.match(card.notSent ?? '', /They ask who is writing: “Am I talking to a bot\?”/);
  const [asked, ...more] = d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'");
  assert.equal(more.length, 0);
  const words = 'No, it is me. See you at eight!';
  await d.phone.change('POST', `/cards/${String(asked?.['id'])}/answer`, { answer: { text: words } });
  const mine = (): Shown | undefined => {
    const [row] = d.rows(
      `SELECT c.id, c.state, c.body FROM cards c JOIN drafts d ON d.card_id = c.id
       WHERE d.context ->> '$.ownAnswer.tried' IS NOT NULL AND d.state = 'open'`,
    );
    return row === undefined
      ? undefined
      : {
          ...(JSON.parse(String(row['body'])) as DraftCard),
          ...{ cardId: String(row['id']), cardState: String(row['state']) },
        };
  };
  await until('it is on a card of its own', () => mine() !== undefined);
  assert.equal(texts.taken.length, 0);
  const [told] = d.rows("SELECT body FROM cards WHERE body ->> 'code' = 'answer_not_sent'");
  assert.match(String(told?.['body']), /Your answer was not sent/);
  const own = mine() ?? assert.fail();
  assert.equal(own.text, words);
  await tapSend(d, own);
  await d.waited(UNDO_MS + 500);
  await isSent(x, own);
  const gone = (): string[][] => texts.taken.map((s) => [s.chat, s.text]);
  assert.deepEqual(gone(), [[sam.chat, words]]);

  // Sam has the answer. What the bot wrote waits for its own signature, and then goes once.
  await d.waited(5 * 60_000);
  assert.deepEqual([gone().length, cardOf(d, 'id = ?', card.cardId).state], [1, 'open']);
  await tapSend(d, cardOf(d, 'id = ?', card.cardId));
  await d.waited(UNDO_MS + 500);
  await isSent(x, card);
  await d.waited(5 * 60_000);
  assert.deepEqual(gone(), [
    [sam.chat, words],
    [sam.chat, card.text],
  ]);
  assert.equal(d.rows("SELECT id FROM cards WHERE kind = 'question' AND state = 'open'").length, 0);
});
