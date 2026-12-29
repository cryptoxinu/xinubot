import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { statedTimes, withIsoDays } from '../../src/memory/dates.ts';
import { predicateKey, short, slug } from '../../src/memory/predicates.ts';
import { holds, matchOf, plain } from '../../src/memory/tombstones.ts';
import { type CaptureLab, captureLab, NOT_SAID, forget, isOver, item, row } from '../support/capture-lab.ts';

/** What is in force: whom it is about, what it says and who knows it. */
const now = (s: CaptureLab): unknown[] =>
  s.facts('valid_to IS NULL').map((f) => [f.subject, f.value, f.knownTo]);
const values = (s: CaptureLab): string[] => s.facts('valid_to IS NULL').map((f) => f.value);
const day = (at: number | null | undefined): string | null =>
  typeof at === 'number' ? new Date(at + 12 * 3_600_000).toISOString().slice(0, 10) : null;
const says =
  (...items: JsonObject[]) =>
  (): JsonObject[] =>
    items;
const DAY = 86_400_000;
const saidAt = (s: CaptureLab, messageId: string): number =>
  Number(
    s.store.readTx((r) => r.prepare('SELECT created_at AS at FROM messages WHERE id = ?').get([messageId]))?.[
      'at'
    ],
  );

// -- A phrase is a hint, and the act needs the reading

test('phrase.never_forget: "never forget" and "don\'t forget" ask that a thing be kept', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const nuts = { subject: 'Idris', predicate: 'allergic_to', value: 'nuts', sensitive: true };
  s.writer = says(item(nuts));
  await s.say(chat, 'Idris is allergic to nuts.');
  // Also when a reading takes it for the contrary.
  for (const read of [says(item(nuts)), says(forget('forget that Idris is allergic to nuts'))]) {
    s.writer = read;
    await s.say(chat, 'Never forget that Idris is allergic to nuts');
  }
  assert.deepEqual([values(s), s.forgotten, s.cards()], [['nuts'], [], []]);

  const said = "Don't forget about Mika's recital on 9 May";
  s.writer = says(item({ kind: 'promise', subject: 'Mika', value: 'recital', due: '2030-05-09' }));
  const year = String(new Date(s.clock.now()).getUTCFullYear());
  s.writer = (_, request) => {
    const today = /Today is \w+, (\d{4}-\d{2}-\d{2})\./.exec(request)?.[1] ?? '';
    const due = `${today.slice(5) <= '05-09' ? year : Number(year) + 1}-05-09`;
    return [item({ kind: 'promise', subject: 'Mika', predicate: 'recital', value: 'recital', due })];
  };
  await s.say(chat, said);
  const kept = s.facts("kind = 'promise'")[0];
  assert.match(kept?.due ?? '', /-05-09$/);
  // The same without a model: it is still something to do on that day.
  s.chain = [];
  await s.say(s.chat({ space: 'personal' }), said);
  const [byCode] = s.facts("space = 'personal'");
  assert.deepEqual([byCode?.kind, byCode?.due, byCode?.open], ['promise', kept?.due, true]);
  assert.match(byCode?.value ?? '', /^Mika's recital on/);
});

test('phrase.alone: without a reading that agrees nothing is deleted or shared, and the owner is asked', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(item({ predicate: 'vet', value: 'Dr Moss', sensitive: true }));
  await s.say(chat, 'My vet is Dr Moss');
  s.writer = () => [];
  await s.say(chat, 'Forget that. Tell everyone.');
  assert.deepEqual([s.forgotten, now(s)], [[], [['owner', 'Dr Moss', ['one']]]]);
  const next = s.chat();
  s.writer = says(item({ predicate: 'dentist', value: 'Dr Orr' }));
  await s.say(next, 'My dentist is Dr Orr');
  s.chain = [];
  await s.say(next, 'Forget about Dr Orr');
  assert.deepEqual([s.forgotten, s.cards().length], [[], 1]);
  await s.tap(s.cards()[0]?.id ?? '', 'doctor dentist, Dr Orr');
  assert.equal(s.forgotten.length, 1);
});

test('phrase.denied: "don\'t tell everyone" keeps a thing with the bot that was told', async (t) => {
  const s = captureLab(t);
  for (const [i, who] of [null, 'everyone', 'only_you'].entries()) {
    s.writer = says(item({ predicate: 'condition', value: 'diabetes', sensitive: true, who }));
    const chat = s.chat({ bot: `bot${i}`, space: i === 0 ? 'work' : `space${i}` });
    await s.say(chat, "Please don't tell everyone, but I have diabetes");
    assert.deepEqual(s.facts().at(-1)?.knownTo, [`bot${i}`], String(who));
  }
});

test('phrase.clause: it holds for what it is said of, and not for the rest of the message', async (t) => {
  const s = captureLab(t);
  const charger = item({
    subject: 'car park',
    predicate: 'charger',
    value: 'in every space of the car park',
  });
  const paulina = item({ subject: 'Paulina Rey', predicate: 'leaves', value: 'let go in March' });
  const text = 'There is a charger in every space of the car park now. Paulina Rey will be let go in March.';
  for (const who of [null, 'every_space']) {
    s.writer = says({ ...charger, who }, { ...paulina, who });
    await s.say(s.chat(), text);
    const rey = s.facts("subject = 'Paulina Rey'").at(-1);
    assert.deepEqual([rey?.scope, rey?.space], ['space:work', 'work']);
  }
  // What it is said of does hold in both spaces, and the other thing in the same message does not.
  s.writer = says(
    item({ predicate: 'nickname', value: 'Bee', who: 'every_space' }),
    item({ subject: 'Ilse Brandt', predicate: 'role', value: 'buyer', who: 'every_space' }),
  );
  await s.say(s.chat(), 'Call me Bee in both spaces. Ilse Brandt is the buyer.');
  assert.deepEqual(
    ["value = 'Bee'", "value = 'buyer'"].map((w) => s.facts(w)[0]?.scope),
    ['owner', 'space:work'],
  );
});

// -- What takes the place of what

test('replace.person: somebody else in the same place is a row about them, and nobody is joined with another', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(item({ subject: 'Hedda', predicate: 'role', value: 'the buyer' }));
  await s.say(chat, 'Hedda is the buyer');
  s.writer = says(
    item({ subject: 'Jonte Friis', predicate: 'role', value: 'the buyer', updates: row('the buyer') }),
  );
  await s.say(chat, 'The buyer is now Jonte Friis: the buyer');
  assert.deepEqual(now(s).toSorted(), [
    ['Hedda', 'the buyer', null],
    ['Jonte Friis', 'the buyer', null],
  ]);
  // A pronoun is no other person. It names nobody either, so what was known of them stays beside it.
  s.writer = says(
    item({
      ...{ subject: 'He', predicate: 'role', value: 'the planner' },
      updates: s.facts("subject = 'Jonte Friis'").at(-1)?.id ?? '',
    }),
  );
  await s.say(chat, 'He is the planner now');
  assert.deepEqual(
    s.facts("valid_to IS NULL AND subject <> 'Hedda'").map((f) => [f.subject, f.value]),
    [
      ['Jonte Friis', 'the buyer'],
      ['Jonte Friis', 'the planner'],
    ],
  );
  // Only words about the role end it: whoever has left may still be the buyer, and that they left is kept too.
  const [hedda] = s.facts("subject = 'Hedda'");
  s.settles = (note, words) => (words.includes('no longer') ? isOver(words) : NOT_SAID(note, words));
  for (const [text, left] of [
    ['Hedda has left', ['Hedda has left', 'the buyer']],
    ['Hedda is no longer the buyer', ['(none)', 'Hedda has left', 'Hedda is no longer the buyer']],
  ] as const) {
    s.writer = says(
      item({
        ...{ subject: 'Hedda', predicate: 'role', value: '', stance: 'denied' },
        ...{ updates: hedda?.id ?? '', span: text },
      }),
    );
    await s.say(chat, text);
    const open = s.facts("subject = 'Hedda' AND valid_to IS NULL").map((f) => f.value);
    assert.deepEqual(open.toSorted(), left);
  }
});

test('later.wins: what was said later stands, whenever the older words are read', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const old = s.sent(chat, 'My vet is Dr Pell');
  s.writer = says(item({ predicate: 'vet', value: 'Dr Moss' }));
  await s.say(s.chat(), 'My vet is Dr Moss');
  s.writer = says(item({ predicate: 'vet', value: 'Dr Pell' }));
  await s.capture.redo();
  assert.equal(s.requests.length, 2);
  assert.deepEqual(values(s), ['Dr Moss']);
  const [pell] = s.facts("value = 'Dr Pell'");
  assert.deepEqual([pell?.source, pell?.supersededBy], [old.messageId, s.facts("value = 'Dr Moss'")[0]?.id]);
  // Nor does an older "no longer" end what was said after it.
  const gone = s.sent(chat, 'Dr Moss is no longer my vet');
  s.writer = says(item({ predicate: 'vet', value: 'Dr Moss', reason: 'she is near' }));
  await s.say(s.chat(), 'My vet is Dr Moss because she is near');
  const [moss] = s.facts('valid_to IS NULL');
  s.writer = says(
    item({
      stance: 'denied',
      predicate: 'vet',
      value: '',
      updates: moss?.id ?? '',
      span: 'Dr Moss is no longer my vet',
    }),
  );
  await s.capture.run(gone.runId);
  assert.deepEqual(values(s), ['Dr Moss']);
});

test('dose.once: a new amount takes the place of the old one when the owner says so, and the card tells nothing of a row that this bot may not know', async (t) => {
  const s = captureLab(t);
  const dose = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'medication', value, sensitive: true, ...more });
  s.writer = says(dose('5 mg Quokkaril'));
  await s.say(s.chat({ bot: 'one' }), 'I take 5 mg Quokkaril');
  // In four ways, each in a chat of its own.
  let before = '5 mg';
  for (const [text, amount] of [
    ['My Quokkaril was changed to 10 mg', '10 mg'],
    ['I take Quokkaril, 15 mg now', '15 mg'],
    ['I take 20 mg Quokkaril instead', '20 mg'],
    ['Mein Quokkaril beträgt jetzt 25 mg', '25 mg'],
  ] as const) {
    s.writer = says(dose(amount, { predicate: 'medication/Quokkaril', updates: row(before) }));
    await s.say(s.chat({ bot: 'one' }), text);
    assert.deepEqual(s.cards(), [], text);
    assert.equal(s.notices().at(-1)?.body['text'], `Quokkaril: ${before} before, ${amount} now.`);
    before = amount;
    assert.deepEqual(values(s), [before], text);
  }
  // Another bot is shown nothing of it, so its reading names no row: both stay, and the owner says.
  const two = s.chat({ bot: 'two' });
  s.judge = () => null;
  s.writer = says(dose('30 mg', { predicate: 'medication/Quokkaril', updates: row(before) }));
  await s.say(two, 'My Quokkaril is 30 mg now');
  assert.ok(!s.requests.at(-1)?.includes(before));
  assert.deepEqual(values(s), [before, 'My Quokkaril is 30 mg now']);
  const [card] = s.cards().filter((c) => c.state === 'open');
  // As a number of its own: an id may hold these two digits by chance.
  assert.doesNotMatch(JSON.stringify(card), /(?<![\w-])25(?![\w-])/, 'nor does the card tell it');
  await s.tap(card?.id ?? '', (card?.body['options'] as string[])[0] ?? '');
  assert.deepEqual(values(s), ['30 mg']);
  assert.equal(s.notices().at(-1)?.body['text'], 'Changed: the medication known to another bot.');
});

test('dose.audience: a change in another chat does not share the time of day kept from the first one', async (t) => {
  const s = captureLab(t);
  const dose = (value: string): JsonObject => item({ predicate: 'medication', value, sensitive: true });
  s.writer = says(dose('5 mg Quokkaril in the morning'));
  await s.say(s.chat({ bot: 'one' }), 'I take 5 mg Quokkaril in the morning');
  s.writer = says(dose('10 mg Quokkaril'));
  await s.say(s.chat({ bot: 'two' }), 'I take 10 mg Quokkaril now');
  await s.say(s.chat({ bot: 'two' }), 'I take 10 mg Quokkaril now');
  const rows = s.facts('valid_to IS NULL');
  assert.deepEqual(
    rows.map((f) => [f.value, f.knownTo]),
    [['10 mg in the morning', ['one']]],
  );
  assert.doesNotMatch(JSON.stringify(s.notices()), /morning/);
});

test('dose.which: an amount that can be of two medicines is asked about, and the card tells no other bot what they are', async (t) => {
  const dose = (value: string): JsonObject => item({ predicate: 'medication', value, sensitive: true });
  for (const bot of ['two', 'one']) {
    const s = captureLab(t);
    s.writer = says(dose('5 mg Quokkaril'), dose('50 mg Wombatol'));
    await s.say(s.chat({ bot: 'one' }), 'I take 5 mg Quokkaril and 50 mg Wombatol');
    s.writer = says(dose('10 mg'));
    await s.say(s.chat({ bot }), 'The dose is 10 mg now');
    assert.deepEqual(values(s), ['5 mg', '50 mg', 'The dose is 10 mg now']);
    const [card] = s.cards();
    if (bot === 'two') {
      assert.ok(card);
      assert.doesNotMatch(JSON.stringify(card), /quokkaril|wombatol/i);
      assert.deepEqual(card.body['options'], ['I’ll tell you in chat', 'No, change nothing']);
      continue;
    }
    assert.deepEqual(card?.body['options'], [
      ...['Quokkaril: 5 mg → 10 mg', 'Wombatol: 50 mg → 10 mg', 'Neither of these'],
    ]);
    await s.tap(card?.id ?? '', 'Quokkaril: 5 mg → 10 mg');
    assert.deepEqual(values(s), ['50 mg', '10 mg']);
  }
});

test('dose.again: a clear answer settles one dose, and a different medicine leaves the question open', async (t) => {
  const dose = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'medication/ramipril', value, sensitive: true, ...more });
  for (const [text, value, updates, left] of [
    ['10 mg', '10 mg', '5 mg', '10 mg'],
    ['It is 10 mg ramipril', '10 mg', null, '10 mg'],
    ['The 10 mg one holds', '10 mg', '10 mg', '10 mg'],
    ['5 mg of ramipril is right', '5 mg', '10 mg', '5 mg'],
  ] as const) {
    const s = captureLab(t);
    const open = () => s.cards().filter((c) => c.state === 'open');
    s.writer = says(dose('5 mg'));
    await s.say(s.chat(), 'I take ramipril, 5 mg');
    s.judge = () => null;
    s.writer = says(dose('10 mg', { updates: row('5 mg') }));
    await s.say(s.chat(), 'The doctor changed the ramipril to 10 mg');
    assert.equal(open().length, 1);
    delete s.judge;
    const read = dose(value, updates === null ? {} : { updates: row(updates) });
    s.writer = says({
      ...read,
      care: { ...(read['care'] as JsonObject), name_words: text.includes('ramipril') ? 'ramipril' : '' },
    });
    const chat = s.chat();
    for (let twice = 0; twice < 2; twice++) await s.say(chat, text);
    assert.deepEqual([values(s), open()], [[left], []], text);
  }

  // Another medicine with the same amount is no answer to that.
  const s = captureLab(t);
  s.writer = says(dose('5 mg'));
  await s.say(s.chat(), 'I take ramipril, 5 mg');
  s.judge = () => null;
  s.writer = says(dose('10 mg', { updates: row('5 mg') }));
  await s.say(s.chat(), 'The doctor changed the ramipril to 10 mg');
  delete s.judge;
  s.writer = says(item({ value: '10 mg', predicate: 'medication/metformin', updates: row('5 mg') }));
  await s.say(s.chat(), 'I also take metformin, 10 mg');
  assert.equal(s.cards().filter((c) => c.state === 'open').length, 1);
  assert.equal(values(s).length, 3);
});

test('again.new: the same words said again bring a moved day, a promise that stands again and a guess that is sure', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const deck = (more: JsonObject): JsonObject =>
    item({ kind: 'promise', predicate: 'deck', value: 'send the deck', ...more });
  const last = () => s.facts("valid_to IS NULL AND predicate NOT GLOB 'status/said*'").at(-1);
  s.settles = (_, words) => isOver(words);
  s.writer = says(deck({ due: '2031-03-03', reason: 'the board asked' }));
  await s.say(chat, 'I will send the deck on 2031-03-03 because the board asked');
  s.writer = says(deck({ due: '2031-03-10' }));
  await s.say(chat, 'I will send the deck on 2031-03-10');
  assert.deepEqual([last()?.due, last()?.reason, last()?.open], ['2031-03-10', 'the board asked', true]);
  s.writer = says(
    item({ kind: 'promise', stance: 'done', value: '', updates: last()?.id ?? '', span: 'the deck' }),
  );
  await s.say(chat, 'I have already sent the deck');
  assert.equal(last()?.open, false);
  s.writer = says(deck({}));
  await s.say(chat, 'I will send the deck');
  assert.deepEqual([last()?.open, last()?.due], [true, null]);

  s.writer = says(item({ predicate: 'landlord', value: 'Mr Vane', stance: 'guessed' }));
  await s.say(chat, 'I think my landlord is Mr Vane');
  assert.equal(last()?.unsure, true);
  s.writer = says(item({ predicate: 'landlord', value: 'Mr Vane' }));
  await s.say(chat, 'My landlord is Mr Vane');
  assert.deepEqual([last()?.value, last()?.unsure], ['Mr Vane', false]);
  const n = s.facts().length;
  await s.say(chat, 'My landlord is Mr Vane');
  assert.equal(s.facts().length, n, 'nothing new, no new row');
});

// -- Times

test('times.stated: since when and until when, as the owner says it', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(item({ predicate: 'home', value: 'Porto', sensitive: false }));
  await s.say(chat, 'I live in Porto');
  s.writer = says(item({ predicate: 'home', value: 'Lisbon', updates: row('Porto') }));
  await s.say(chat, 'I moved to Lisbon in March 2024');
  const lisbon = s.facts('valid_to IS NULL').at(-1);
  assert.deepEqual([lisbon?.value, day(lisbon?.validFrom)], ['Lisbon', '2024-03-01']);
  s.writer = says(item({ predicate: 'office', value: 'Porto', stance: 'affirmed' }));
  await s.say(chat, 'Until March 2024 my office was in Porto');
  const [office] = s.facts("predicate = 'place/office' OR predicate = 'office'");
  assert.deepEqual(day(office?.validTo), '2024-03-01');
  // Of two things in a sentence, each has the time of its own clause.
  s.writer = says(
    item({ predicate: 'employer', value: 'Harbour Bank' }),
    item({ predicate: 'hobby', value: 'chess' }),
  );
  await s.say(chat, 'I joined Harbour Bank in May 2023, and I like chess');
  assert.deepEqual(
    ['Harbour Bank', 'chess'].map(
      (v) => day(s.facts(`value = '${v}'`)[0]?.validFrom)?.slice(0, 7) === '2023-05',
    ),
    [true, false],
  );
  assert.deepEqual(statedTimes('I will move in March 2090', '2027-03-01'), {});
  assert.deepEqual(statedTimes('Yara is on leave until August', '2027-03-01'), {}, 'the August to come');
  assert.deepEqual(statedTimes('Yara was on leave until August', '2027-03-01'), { to: '2026-08-01' });
});

test('days.own: what was said on two days is read by the day of each', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const painters = await s.say(chat, 'The painters come tomorrow');
  const first = s.clock.now();
  s.clock.set(DAY);
  const plumber = await s.say(chat, 'The plumber comes tomorrow');
  s.clock.set(15 * 60_000 + 1);
  s.writer = (said) => {
    assert.match(said, /\(said on \d{4}-\d{2}-\d{2}\)\nThe painters/);
    return [
      item({ subject: 'painters', predicate: 'come', value: 'tomorrow', span: 'The painters come tomorrow' }),
      item({ subject: 'plumber', predicate: 'comes', value: 'tomorrow', span: 'The plumber comes tomorrow' }),
    ];
  };
  await s.capture.session(chat);
  const in24 = (n: number): string => new Date(first + n * DAY).toISOString().slice(0, 10);
  assert.deepEqual(
    s.facts().map((f) => [f.subject, f.value]),
    [
      ['painters', in24(1)],
      ['plumber', in24(2)],
    ],
  );
  // Each names the message that says it, and holds since then.
  assert.deepEqual(
    s.facts().map((f) => [f.source, f.validFrom]),
    [painters, plumber].map(({ messageId }) => [messageId, saidAt(s, messageId)]),
  );
  // Two messages that a run finds together, of two days, are read apart.
  const n = s.requests.length;
  const a = s.sent(chat, 'The gardener comes tomorrow');
  s.clock.set(DAY);
  const b = s.sent(chat, 'The roofer comes tomorrow');
  s.store.tx((tx) => tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([b.runId, a.messageId]));
  s.writer = (said) => [
    item({
      subject: said.includes('gardener') ? 'gardener' : 'roofer',
      predicate: 'comes',
      value: 'tomorrow',
    }),
  ];
  await s.capture.run(b.runId);
  assert.equal(s.requests.length, n + 2);
  assert.deepEqual(
    ['gardener', 'roofer'].map((w) => s.facts(`subject = '${w}'`)[0]?.value),
    [in24(2), in24(3)].map((d) => d),
  );
});

test('source.own: of the same words in two messages, the one that names the thing is its source', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const first = s.sent(chat, 'Send the boiler report by Friday');
  const second = s.sent(chat, 'And the piano tuner comes by Friday');
  s.store.tx((tx) =>
    tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([second.runId, first.messageId]),
  );
  // Another part has the first one, and memory keeps nothing of it.
  s.taken.set(first.messageId, [{ start: 0, end: 'Send the boiler report by Friday'.length }]);
  s.writer = says(
    item({ subject: 'boiler report', predicate: 'due', value: 'by Friday' }),
    item({ subject: 'piano tuner', predicate: 'comes', value: 'by Friday' }),
  );
  await s.capture.run(second.runId);
  assert.deepEqual(
    s.facts().map((f) => [f.subject, f.source]),
    [['piano tuner', second.messageId]],
  );
});

test('days.this_friday: said on a Friday it is that day, and "next" is a week later', () => {
  const friday = '2027-03-05';
  const read = (text: string): string => withIsoDays(text, friday);
  assert.deepEqual(
    ['this Friday', 'on Friday', 'by Friday', 'next Friday', 'last Friday', 'this Monday'].map(read),
    [...['2027-03-05', 'on 2027-03-05', 'by 2027-03-05', '2027-03-12', '2027-02-26', '2027-03-08']],
  );
});

// -- Keys and languages

test('key.no_value: a key holds no value, and two long ones that begin alike stay two', () => {
  const key = predicateKey('medication/5_mg_quokkaril', '5 mg Quokkaril');
  assert.match(key, /^medication\/~[0-9a-f]{16}$/);
  assert.equal(
    predicateKey('medication', '10 mg Quokkaril daily'),
    predicateKey('medication', '5 mg Quokkaril'),
  );
  assert.ok(!predicateKey('allergic_to/cashews', 'cashews').includes('cashew'));
  const long = 'what the committee of the northern harbour association decided about the ';
  assert.notEqual(predicateKey(`${long}boats`, 'x'), predicateKey(`${long}nets`, 'x'));
  assert.notEqual(short(slug(`${long}boats`)), short(slug(`${long}nets`)));
  assert.ok(predicateKey(`${long}boats`, 'x').length <= 60);
});

test('language.any: words without borders are found, and no English phrase is needed', async (t) => {
  assert.ok(holds(plain('我对百合过敏'), '百合'));
  assert.ok(!holds('the scart', 'cart'));
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(item({ predicate: 'allergic_to', value: '百合', sensitive: true, span: '我对百合过敏' }));
  await s.say(chat, '我对百合过敏');
  s.writer = says(
    item({ predicate: 'medication', value: '5 mg Quokkaril', span: 'Ich nehme 5 mg Quokkaril' }),
  );
  await s.say(chat, 'Ich nehme 5 mg Quokkaril');
  assert.deepEqual(values(s), ['百合', '5 mg']);
  const [lily] = s.facts();
  s.writer = says(forget('Vergiss das mit den Blumen', lily?.id));
  await s.say(chat, 'Vergiss das mit den Blumen');
  assert.deepEqual(s.forgotten, [[lily?.id]]);
});

test('phone.firm: the number of a firm is no secret of anybody, and that of a person stays with one bot', async (t) => {
  const s = captureLab(t);
  const phone = (subject: string, value: string): JsonObject =>
    item({ subject, predicate: 'phone', value, sensitive: false });
  s.writer = says(phone('Harbour Clinic', '+44 20 7946 0123'), phone('Ilse Brandt', '+44 20 7946 0456'));
  await s.say(s.chat(), 'Harbour Clinic is on +44 20 7946 0123 and Ilse Brandt on +44 20 7946 0456');
  assert.deepEqual(
    s.facts().map((f) => [f.subject, f.sensitive, f.knownTo]),
    [
      ['Harbour Clinic', false, null],
      ['Ilse Brandt', true, ['one']],
    ],
  );
});

test('forget.said_twice: every round in which a forgotten thing was said is hidden with it, in this space only', async (t) => {
  const s = captureLab(t);
  s.writer = says(item({ predicate: 'landlord', value: 'Mr Vane' }));
  const chat = s.chat();
  await s.say(chat, 'My landlord is Mr Vane');
  const round = (text: string, space = 'work'): string => {
    const path = s.newId('msg');
    s.chunk({ kind: 'round', text, path, space, scope: 'thread:thr_9' });
    return path;
  };
  const again = round('And by the way, Mr Vane is my landlord. Noted.');
  const other = round('The vane on the roof turns. Yes.');
  const personal = round('Mr Vane called.', 'personal');
  const { refs } = s.store.readTx((r) => matchOf(r, [s.facts()[0]?.id ?? '']));
  assert.deepEqual(
    [again, other, personal].map((p) => refs.includes(p)),
    [true, false, false],
  );
});
