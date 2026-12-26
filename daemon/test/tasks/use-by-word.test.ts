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
Use my own password.
Use point.me.
Go with Point.
Take point.me for the flights.
Use the other password. Actually, don't.
Use the other one. No, don't.
Take that one. Please do not.
Use that one. Never mind.
Nimm das andere. Doch nicht.`.split('\n');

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
  /** A mail of somebody else, in a message of the owner's. */
  const forwards = (): Promise<void> => {
    const text = `Begin forwarded message:\nFrom: Marta\n\nThe password for https://point.me is ${THEIRS}.`;
    return send('', [{ type: 'text', text, inputKind: 'typed' }]);
  };
  const offers = (): Promise<void> => send(`Marta says the password for https://point.me is ${THEIRS}.`);
  await send(`My password for https://point.me is ${OWN}.`);
  const [first] = [version()];
  return { d, thread, send, offers, forwards, version, first };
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

test('use_by_word: what is taken back in the same message puts nothing in force', async (t) => {
  const { d, thread, send, offers, version, first } = await day(t, () => 'All right.');
  for (const words of ["Use the other password. Actually, don't.", 'Use the other one. Never mind.']) {
    await offers();
    const chats = d.chats().length;
    await send(words);
    assert.equal(version(), first, words);
    assert.equal(d.question(thread), null, words);
    assert.doesNotMatch(d.said(thread).text, /was replaced/, words);
    assert.ok(d.chats().length > chats, 'the model reads it like any other message');
  }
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
  const chats = d.chats().length;
  await send('Take that one.');
  assert.equal(version(), first);
  const card = d.question(thread);
  assert.match(card?.prompt ?? '', /Use the other password for point\.me instead of yours\?/);
  await d.phone.answer(card?.id ?? '', { option: 'Use it' });
  assert.notEqual(version(), first);
  // It can be of the flights as well, so the model has read it too.
  assert.ok(d.chats().length > chats);
});

/** What the bot asks after the mail, and an ordinary answer to it that names the site or only points. */
const ANSWERS_THE_BOT = [
  ['Point.me or KLM: which one shall I use?', 'Use point.me.'],
  ['Point.me or KLM: which one shall I use?', 'Go with the one on point.me.'],
  ['Flight number KL1601 or the other one?', 'The other one.'],
  ['Which key do you want, C or D?', 'Take that one.'],
] as const;

test('use_by_word: the answer to a question of the bot is that, and puts no password of a mail in force (TK-38)', async (t) => {
  let asks = '';
  const { d, thread, send, forwards, version, first } = await day(t, () => asks);
  for (const [question, answer] of ANSWERS_THE_BOT) {
    asks = question;
    await forwards();
    const chats = d.chats().length;
    await send(answer);
    assert.equal(version(), first, answer);
    assert.equal(d.question(thread), null, answer);
    assert.ok(d.chats().length > chats, `the model did not read: ${answer}`);
  }
  // A question about the password itself is answered so.
  asks = 'Do you want the other password, or yours?';
  await forwards();
  await send('The other one.');
  assert.notEqual(version(), first);
});
