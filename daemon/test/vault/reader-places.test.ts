import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Said } from '../../src/vault/reader/ask.ts';
import { suspect } from '../../src/vault/suspect.ts';
import { FakeReader } from '../support/fake-reader.ts';
import { vaultLab } from '../support/vault-lab.ts';

/*
 * Code proposes the places where it would have held words back, and the reader judges each of them. `sure`: how sure it
 * is of the pieces that a test names, and of nothing else.
 */

const reads = (find: string, sure: Record<string, number>) => {
  const reader = new FakeReader(() => find);
  const checked: string[] = [];
  reader.sure = (_: Said, piece) => {
    checked.push(piece);
    return sure[piece] ?? 0;
  };
  return { reader, checked };
};
type Lab = Awaited<ReturnType<typeof vaultLab>>;
const bot = (x: Lab, threadId: string, text: string): void =>
  void x.g.host.store.tx((tx) =>
    tx.putMessage({
      ...{ threadId, role: 'bot', source: 'bot', origin: 'agent' },
      blocks: [{ type: 'text', text, inputKind: 'typed' }],
    }),
  );

test('reader.places: a value that it did not name is taken when it is sure of the place code asks about', async (t) => {
  const { reader, checked } = reads('NONE', { 'thunder road': 0.9 });
  const x = await vaultLab(t, { reader });
  const said = 'my hulu one is thunder road, the kids love it';
  const { messageId } = await x.say(x.g.thread(), said);
  assert.equal(x.text(messageId), 'my hulu one is [vault: Hulu, may end sooner], the kids love it');
  assert.ok(checked.includes('thunder road'));
  // In doubt nothing is taken.
  reader.sure = () => 0.1;
  const again = await x.say(x.g.thread(), said);
  assert.equal(x.text(again.messageId), said);
});

test('reader.places: a take that rests on a word beside it can be dropped, and one with a form cannot', async (t) => {
  const { reader } = reads('NONE', {});
  const x = await vaultLab(t, { reader });
  const talk = 'the door code is 1887 letters long';
  const plain = await x.say(x.g.thread(), talk);
  assert.equal(x.text(plain.messageId), talk);
  const strong = await x.say(x.g.thread(), 'the hulu password is Trout77!xQ9z');
  assert.doesNotMatch(x.text(strong.messageId), /Trout77/);
});

test('reader.places: a plain word needs less when the reader says what it opens', async (t) => {
  const { reader } = reads('wifi password of the boat => saltwater', { saltwater: 0.02 });
  const x = await vaultLab(t, { reader });
  const named = await x.say(x.g.thread(), 'wifi on board is saltwater');
  assert.doesNotMatch(x.text(named.messageId), /saltwater/);
  reader.answer = () => 'saltwater';
  const bare = await x.say(x.g.thread(), 'wifi on board is saltwater');
  assert.match(x.text(bare.messageId), /saltwater/);
});

test('reader.places: the whole answer to a question for a secret is a candidate, also when the name stands before the question', async (t) => {
  const { reader } = reads('NONE', { 'seven quiet foxes': 0.8 });
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  await x.say(thread, 'open the shared folder');
  bot(x, thread, 'It asks for a passphrase. Which one is it?');
  const { messageId } = await x.say(thread, 'seven quiet foxes');
  assert.doesNotMatch(x.text(messageId), /foxes/);
  // "For what time?" asks for no secret.
  const court = x.g.thread();
  await x.say(court, 'book the court');
  bot(x, court, 'For what time?');
  reader.sure = () => 1;
  const time = await x.say(court, '19 30');
  assert.equal(x.text(time.messageId), '19 30');
});

test('reader.places: the rest of a value goes out too, and where one line of a list has a value the others are asked about', async (t) => {
  const { reader, checked } = reads('NONE', { '15': 0.9, tuliptree: 0.8, '448812': 0.9 });
  const x = await vaultLab(t, { reader });
  const thread = x.g.thread();
  await x.say(thread, 'new door code starts with 4829');
  const rest = await x.say(thread, 'and ends in 15');
  assert.doesNotMatch(x.text(rest.messageId), /15/);
  await x.say(x.g.thread(), 'logins you asked for. bank app: 448812. email: tuliptree. all good');
  assert.ok(checked.includes('tuliptree'), checked.join(' | '));
});

test('reader.places: a sentence about a secret, the name of a column and where a key lies are no values', async (t) => {
  const { reader } = reads('', {});
  const x = await vaultLab(t, { reader });
  for (const [text, find] of [
    ['i lost the hulu login, it is the one with dads email', 'password of hulu => the one with dads email'],
    ['why is the login table slow, SELECT password_hash FROM users', 'password => password_hash'],
    ['the key is under the blue pot, see you sunday', 'secret value: key => under the blue pot'],
    ['the order number for the wifi box is 90 44 12', 'order number => 90 44 12'],
  ] as const) {
    reader.answer = () => find;
    reader.sure = (_, piece) => (find.endsWith(`=> ${piece}`) ? 1 : 0);
    const { messageId } = await x.say(x.g.thread(), text);
    assert.equal(x.text(messageId), text);
  }
});

test('intake.question: a bare answer to a question that asked for no secret is none, and the reader is not asked', async (t) => {
  const { reader } = reads('', {});
  reader.sure = () => 1;
  const x = await vaultLab(t, { reader });
  const ask = async (first: string, question: string, answer: string): Promise<string> => {
    const thread = x.g.thread();
    await x.say(thread, first);
    bot(x, thread, question);
    reader.asked.length = 0;
    reader.answer = () => `code => ${answer}`;
    return x.text((await x.say(thread, answer)).messageId);
  };
  for (const [first, question, answer] of [
    ['order the shoes', 'Which size?', '44'],
    ['the alarm code should change', 'For which day?', '1204'],
    ['set a new wifi password for the guests', 'How many guests are there?', '1200'],
    ['the door code is wrong', 'Which door do you mean?', 'garage'],
    ['save the netflix password', 'What should I call it?', 'marigold'],
  ] as const) {
    assert.equal(await ask(first, question, answer), answer, question);
    assert.equal(reader.asked.length, 0, question);
  }
  // The same words after a question for a secret go out.
  for (const [question, answer] of [
    ['What is the new code?', '1204'],
    ['And the password?', 'marigold'],
  ] as const)
    assert.doesNotMatch(await ask('the alarm code should change', question, answer), new RegExp(answer));
});

test('intake.rest: a small word before the rest of a value hides nothing of it', async (t) => {
  const { reader } = reads('', { '71': 1, kettle9: 1, 'yellow boat': 1 });
  const x = await vaultLab(t, { reader });
  for (const [first, second, rest] of [
    ['the garage code is 4471', 'uh and then 71', '71'],
    ['the wifi password is copper88', 'so, kettle9', 'kettle9'],
    ['the wifi password is copper88', 'well after that yellow boat', 'yellow boat'],
  ] as const) {
    const thread = x.g.thread();
    await x.say(thread, first);
    const { messageId } = await x.say(thread, second);
    assert.equal(x.text(messageId).includes(rest), false, second);
  }
});

test('suspect: a long message goes to the reader for what it opens, and a short one of every day does not', () => {
  const told =
    'the trip was long and the kids slept all the way, tom came by with soup in the evening and i put it in the share, its still peppermint, what should we cook on sunday';
  assert.equal(suspect(told), true);
  assert.equal(suspect('i put it in the share'), false);
  assert.equal(suspect('security answers for the union, pet biscuit, street elmhurst'), true);
  assert.equal(suspect('der schuppen, acht zwei sechs'), true, 'a number in German words');
});
