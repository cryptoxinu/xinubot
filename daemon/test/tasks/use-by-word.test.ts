import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { saysUse } from '../../src/tasks/route/using.ts';
import { decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';

const TAKES = `Yes, take that one.
Use this one.
Use the other one please.
Take the new password.
Yes please, use that.
Go with the other one.
Can you use that one?
Use the one from the mail.
Not mine, the other one.
Switch to the new one.
Use that password for point.me.
Nimm das andere.
Ja, nimm das.
Bitte nimm das neue Passwort.
Usa la otra.
Sí, usa esa.
Prends l'autre.
Oui, utilise celui-là.
Neem de andere.`.split('\n');
const TAKES_NOTHING = `Keep mine.
No, keep the old one.
Don't use that one.
No thanks.
Behalte meins.
Nimm das nicht.
Garde le mien.
Which one is better?
Is that the new one?
Thanks!
Use the red pan for the fish.
Take the bins out.
What is the weather?
Take a photo of it.
I will take the bus.
He said "use that one".
Use my own password.`.split('\n');

test('use_by_word: a clause that says it and nothing more is sure, and a refusal or other work never is', () => {
  for (const words of TAKES) assert.equal(saysUse(words, ['point.me', 'point'])?.says, 'sure', words);
  for (const words of TAKES_NOTHING)
    assert.notEqual(saysUse(words, ['point.me', 'point'])?.says, 'sure', words);
});

const [OWN, THEIRS] = ['marmaladejar7', 'kettledrum55'];
async function day(t: TestContext, answers: (words: string) => string) {
  const d = await teachDay(t, {
    writes: () => proposal({ title: 'Fares', when: 'Whenever I ask for fares' }),
    chat: decidesBy(
      (words) => (/^undo/iu.test(words) ? { as: 'undo' } : null),
      (seen) => {
        const words = seen.blocks.findLast((b) => b.role === 'user')?.text ?? '';
        return says(answers(words));
      },
    ),
  });
  const thread = await d.thread();
  const version = () =>
    Number(d.rows("SELECT version FROM vault_items WHERE state <> 'removed'")[0]?.['version']);
  const send = async (words: string, blocks?: Json) => {
    const body = blocks === undefined ? {} : { blocks };
    const { runId } = await d.phone.send(thread, blocks === undefined ? words : '', body);
    await d.settled(runId as string);
  };
  const offers = (): Promise<void> => send(`Marta says the password for https://point.me is ${THEIRS}.`);
  await send(`My password for https://point.me is ${OWN}.`);
  const [first] = [version()];
  return { d, thread, send, offers, version, first };
}

test('use_by_word: right after the offer "take that one" does what the tap does, and an undo offers it again', async (t) => {
  const { d, thread, send, offers, version, first } = await day(t, () => 'I kept yours.');
  for (const words of ['Yes, take that one.', 'Nimm das andere.', 'Use the new password for point.me.']) {
    await offers();
    assert.equal(version(), first, words);
    const chats = d.chats().length;
    await send(words);
    assert.notEqual(version(), first, words);
    assert.match(d.said(thread).text, /Your password for point\.me was replaced\./, words);
    assert.equal(d.chats().length, chats, 'no model is asked');
    await send('Undo that.');
    assert.equal(version(), first, words);
    assert.equal(d.said(thread).receipts[0]?.change, 'offered');
  }
  // It is offered again, so the word works again.
  await send('Use the other one.');
  assert.notEqual(version(), first);
});

test("use_by_word: only the owner's own words, right after it, take a password of somebody else", async (t) => {
  const { d, thread, send, offers, version, first } = await day(t, (words) =>
    words.includes('password') ? 'Shall I book the red one or the blue one?' : 'All right.',
  );
  const pasted: JsonObject[] = [{ type: 'text', text: 'Yes, take that one.', inputKind: 'pasted' }];
  await offers();
  // The bot has asked something else, and this answers it.
  await send('Take that one.');
  assert.equal(version(), first);
  assert.equal(d.question(thread), null);
  await offers();
  await send('', pasted);
  assert.equal(version(), first);
  // Other talk lies between.
  await offers();
  await send('How is the weather?');
  await send('Use that one.');
  assert.equal(version(), first);
  assert.equal(d.question(thread), null);
  // Whoever names it means it, whatever the bot has said since.
  await offers();
  await send('Use the new password.');
  assert.notEqual(version(), first);
});

test('use_by_word: where the bot has spoken of something else, a card asks which one is meant', async (t) => {
  const { d, thread, send, offers, version, first } = await day(
    t,
    () => 'The flights to Porto are cheap today.',
  );
  await offers();
  await send('Take that one.');
  assert.equal(version(), first);
  const card = d.question(thread);
  assert.match(card?.prompt ?? '', /Use the other password for point\.me instead of yours\?/);
  await d.phone.answer(card?.id ?? '', { option: 'Use it' });
  assert.notEqual(version(), first);
});
