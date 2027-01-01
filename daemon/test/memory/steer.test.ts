import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openOf } from '../../src/store/index.ts';
import { type About, placeOf } from '../../src/memory/place.ts';
import { ownWords } from '../../src/memory/pass/own-words.ts';
import { phrasesIn } from '../../src/memory/pass/phrases.ts';
import { predicateOf, valueKey } from '../../src/memory/predicates.ts';
import { type CaptureLab, captureLab, forget, item } from '../support/capture-lab.ts';

const PEANUTS = valueKey('peanuts');
const knows = (s: CaptureLab): unknown[] =>
  s.facts('valid_to IS NULL').map((f) => [f.predicate, f.knownTo, f.knownBy]);

test('scope.place: a model says what a thing is about, and code where it belongs', () => {
  const ctx = { bot: 'one', space: 'work', threadId: 'thr_1' };
  const place = (o: {
    about?: About;
    predicate?: string;
    sensitive?: boolean;
    word?: 'only_you' | 'everyone';
    both?: boolean;
    shared?: boolean;
    subject?: string;
  }): unknown[] => {
    const p = placeOf({
      ...{
        ctx,
        about: o.about,
        subject: o.subject ?? 'owner',
        predicate: predicateOf(o.predicate ?? 'role'),
      },
      ...{ sensitive: o.sensitive === true, word: o.word, bothSpaces: o.both === true },
      shared: o.shared === true,
    });
    return [p.scope, p.space, p.knownTo, p.knownBy];
  };
  const all = ['space:work', 'work', null, 'rule'];
  assert.deepEqual(place({}), all);
  assert.deepEqual(place({ about: 'person' }), all);
  assert.deepEqual(place({ about: 'bot' }), ['bot:one@work', 'work', null, 'rule']);
  assert.deepEqual(place({ about: 'work' }), ['thread:thr_1', 'work', null, 'rule']);
  assert.deepEqual(place({ sensitive: true }), ['space:work', 'work', ['one'], 'rule']);
  assert.deepEqual(place({ sensitive: true, shared: true }), all);
  assert.deepEqual(place({ word: 'only_you' }), ['space:work', 'work', ['one'], 'owner']);
  assert.deepEqual(place({ word: 'everyone', sensitive: true }), ['space:work', 'work', null, 'owner']);
  assert.deepEqual(place({ predicate: 'time_zone' }), ['owner', null, null, 'rule']);
  assert.deepEqual(place({ predicate: 'time_zone', subject: 'Ilse Brandt' }), all);
  assert.deepEqual(place({ both: true }), ['owner', null, null, 'rule']);
  assert.deepEqual(place({ both: true, sensitive: true }), ['space:work', 'work', ['one'], 'rule']);
  assert.deepEqual(place({ predicate: 'time_zone', word: 'only_you' }), [
    ...['space:work', 'work', ['one'], 'owner'],
  ]);
});

test('phrases: they count at the edge of a word, in the sentence they stand in, and after a bot some more', () => {
  const classes = (text: string, answersBot = false): string[] =>
    phrasesIn(text, { answersBot }).map((p) => p.class);
  assert.deepEqual(classes('Remember that I park on level 3.'), ['fact']);
  assert.deepEqual(classes("Don’t forget: it's Friday now"), ['fact', 'correction']);
  assert.deepEqual(classes('I nevertheless went'), []);
  assert.deepEqual(classes('No, the other one', true), ['correction']);
  assert.deepEqual(classes('No, the other one'), []);
  assert.deepEqual(classes('Whenever I ask for the numbers, sort them. Just between us.'), [
    'task',
    'only_you',
  ]);
  const text = [{ type: 'text' as const, text: 'one "two" three', inputKind: 'typed' as const }];
  assert.equal(ownWords(text), 'one "two" three');
});

test('phrases.cheap: a text is looked at only by the patterns whose words it holds, in any letters', (t) => {
  const classes = (text: string): string[] => phrasesIn(text, { answersBot: true }).map((p) => p.class);
  const looks = t.mock.method(RegExp.prototype, Symbol.search);
  assert.deepEqual(classes('my shed password is [vault: Shed]'), []);
  assert.equal(looks.mock.callCount(), 0, 'each of them would be compiled for it');
  // A pattern without regard to capitals takes these for a k and an s too.
  assert.deepEqual(classes('\u212Aeep in mind: level 3'), ['fact']);
  assert.deepEqual(classes('It is alway\u017F level 3'), ['standing']);
  assert.ok(looks.mock.callCount() > 0);
});

test('audience.word: "only you" and "tell everyone" in the same breath, and about what was said before', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = () => [item({ predicate: 'nickname', value: 'Bee' })];
  await s.say(chat, 'My sister calls me Bee. Only you.');
  assert.deepEqual(knows(s), [['nickname', ['one'], 'owner']]);
  const [bee] = s.facts();
  s.writer = () => [item({ value: 'Bee', who: 'everyone', updates: bee?.id ?? '', span: 'that' })];
  await s.say(chat, 'You can tell everyone about that');
  assert.deepEqual(knows(s), [['nickname', null, 'owner']]);
  s.writer = () => [
    item({ predicate: 'vet', value: 'Dr Moss' }),
    item({ predicate: 'drives', value: 'a van' }),
  ];
  await s.say(chat, 'My vet is Dr Moss and I drive a van');
  s.writer = () => [];
  await s.say(chat, 'Just between us');
  assert.deepEqual(s.cards(), []);
  assert.deepEqual(knows(s).slice(1), [
    ['vet', ['one'], 'owner'],
    ['drives', ['one'], 'owner'],
  ]);
  assert.equal(s.heard.length, 2, 'what is only for this bot is told to nobody');
});

test('audience.word: "only you" holds for what every space would know', async (t) => {
  const s = captureLab(t);
  s.writer = (said) => (said.includes('Danish') ? [item({ predicate: 'language', value: 'Danish' })] : []);
  const chat = s.chat();
  await s.say(chat, 'I speak a little Danish.');
  assert.deepEqual(
    s.facts().map((f) => f.scope),
    ['owner'],
  );
  await s.say(chat, 'Only you.');
  assert.deepEqual(
    s.facts('valid_to IS NULL').map((f) => [f.scope, f.value, f.knownTo, f.knownBy]),
    [['space:work', 'Danish', ['one'], 'owner']],
  );
});

test('audience.moves: a sensitive thing stays with the bot that was told, until the owner tells another', async (t) => {
  const s = captureLab(t);
  s.writer = () => [item({ predicate: 'allergic_to', value: 'peanuts', sensitive: true })];
  await s.say(s.chat({ bot: 'one' }), 'I am allergic to peanuts');
  assert.deepEqual(knows(s), [['allergic_to/' + PEANUTS, ['one'], 'rule']]);
  await s.say(s.chat({ bot: 'two' }), 'I am allergic to peanuts');
  assert.deepEqual(knows(s), [['allergic_to/' + PEANUTS, ['one', 'two'], 'told_again']]);
  assert.equal(s.facts().length, 1);
  const personal = s.chat({ bot: 'one', space: 'personal' });
  s.writer = () => [item({ predicate: 'allergic_to', value: 'peanuts', sensitive: true })];
  await s.say(personal, 'I am allergic to peanuts');
  assert.deepEqual(
    s.facts().map((f) => [f.scope, f.labels.spaces]),
    [
      ['space:work', ['work']],
      ['space:personal', ['personal']],
    ],
  );
});

test('forget.word: "forget that" takes the one thing it is about, asks among several, and is no news', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = () => [item({ predicate: 'vet', value: 'Dr Moss' })];
  await s.say(chat, 'My vet is Dr Moss');
  const [vet] = s.facts();
  s.writer = () => [forget('Forget that', vet?.id), item({ predicate: 'vet', value: 'Dr Moss' })];
  await s.say(chat, 'Forget that');
  assert.deepEqual(s.forgotten, [[vet?.id]]);
  assert.equal(s.facts().length, 1);
  s.writer = () => [
    item({ predicate: 'drives', value: 'a van' }),
    item({ predicate: 'dentist', value: 'Dr Orr' }),
  ];
  await s.say(chat, 'I drive a van and my dentist is Dr Orr');
  s.writer = () => [forget('forget about the van')];
  await s.say(chat, 'forget about the van');
  assert.equal(s.forgotten.length, 2);
  s.writer = () => [
    item({ predicate: 'drives', value: 'a van' }),
    item({ predicate: 'hobby', value: 'chess' }),
  ];
  await s.say(chat, 'I drive a van again and my hobby is chess');
  const vans = s.facts("value = 'a van'");
  assert.equal(vans[0]?.supersededBy, vans[1]?.id, 'the owner said it again, so it is back');
  s.writer = () => [forget('Forget that')];
  await s.say(chat, 'Forget that');
  const [card] = s.cards();
  assert.equal(card?.body['prompt'], 'Which of these should I forget?');
  assert.equal(s.forgotten.length, 2);
  await s.tap(card.id, 'None of them');
  assert.equal(s.forgotten.length, 2);
});

test('forget.replay: an answer is not consumed if the order to forget cannot be written', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = () => [
    item({ predicate: 'drives', value: 'a van' }),
    item({ predicate: 'hobby', value: 'chess' }),
  ];
  await s.say(chat, 'I drive a van and my hobby is chess');
  s.writer = () => [forget('Forget that')];
  await s.say(chat, 'Forget that');
  const card = s.cards()[0]!;
  const [choice] = card.body['options'] as string[];
  assert.ok(choice);
  const sql = (statement: string) => s.store.tx((tx) => openOf(tx).db.exec(statement));
  sql("CREATE TEMP TRIGGER full BEFORE INSERT ON tombstones BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await assert.rejects(s.tap(card.id, choice), /disk full/);
  sql('DROP TRIGGER full');
  const count = () => s.store.readTx((r) => r.prepare('SELECT count(*) AS n FROM tombstones').get([])?.['n']);
  assert.equal(count(), 0);
  await s.again().redoAnswers();
  await s.again().redoAnswers();
  assert.equal(count(), 1);
});

test('digest.second_reading: once, for what no row names, when a chat has been still, and never for nothing', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  await s.say(chat, 'We will meet Tomas Reyl at the pier');
  s.writer = () => [item({ predicate: 'vet', value: 'Dr Moss' })];
  await s.say(chat, 'My vet is Dr Moss');
  await s.say(chat, 'ok thanks');
  assert.equal(s.requests.length, 2);
  await s.capture.session(chat);
  assert.equal(s.requests.length, 2, 'the chat goes on');
  s.clock.set(15 * 60_000);
  assert.deepEqual(s.capture.unfinished(), [chat]);
  s.writer = () => [
    item({ subject: 'Tomas Reyl', predicate: 'meeting', value: 'at the pier' }),
    item({ predicate: 'vet', value: 'Dr Moss' }),
  ];
  await Promise.all([s.capture.session(chat), s.again().session(chat)]);
  assert.match(s.requests.at(-1) ?? '', /<owner_said>\nWe will meet Tomas Reyl at the pier\n<\/owner_said>/);
  const n = s.requests.length;
  await s.capture.session(chat);
  assert.deepEqual([s.requests.length, s.capture.unfinished()], [n, []]);
  assert.deepEqual(
    s.facts().map((f) => f.value),
    ['Dr Moss', 'at the pier'],
  );
});

test('digest.second_reading: it does not bring back what the owner had forgotten', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  await s.say(chat, 'My vet is Dr Moss, by the way');
  s.writer = () => [item({ predicate: 'vet', value: 'Dr Moss' })];
  await s.say(chat, 'And again: my vet is Dr Moss');
  s.writer = () => [forget('Forget that')];
  await s.say(chat, 'Forget that');
  s.clock.set(15 * 60_000);
  s.writer = () => [item({ predicate: 'vet', value: 'Dr Moss' })];
  await s.capture.session(chat);
  assert.equal(s.facts().length, 1);
});
