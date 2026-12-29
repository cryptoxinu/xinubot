import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { keptOf } from '../../src/memory/kept.ts';
import { unsettle } from '../../src/memory/pass/apply.ts';
import type { Decision } from '../../src/memory/pass/decide.ts';
import { settledBy, toSettle } from '../../src/memory/pass/settle.ts';
import { blockOf } from '../../src/memory/retrieve/block.ts';
import type { Fact } from '../../src/memory/types.ts';
import { resolveInputs } from '../../src/tasks/inputs/resolve.ts';
import type { TaskInput } from '../../src/tasks/schema/types.ts';
import { ownerName } from '../../src/voices/who.ts';
import {
  type CaptureLab,
  NOT_SAID,
  type Settles,
  captureLab,
  isOver,
  item,
  row,
} from '../support/capture-lab.ts';
import { contextOf } from '../support/memory-lab.ts';

/** What counts now of two things that may not both hold, for whoever reads a value, and what may end one of them. */

type Of = (predicate: string, value: string, more?: JsonObject) => JsonObject;
const fact: Of = (predicate, value, more = {}) => item({ predicate, value, ...more });
const grave: Of = (predicate, value, more = {}) => fact(predicate, value, { sensitive: true, ...more });
const lives = (city: string, before?: string): JsonObject =>
  fact('lives_in', city, before === undefined ? {} : { updates: row(before) });
const settled: Settles = (_, words) => isOver(words);
type Told = readonly [text: string, ...found: JsonObject[]];
async function tell(s: CaptureLab, chat: string, [text, ...found]: Told): Promise<void> {
  s.writer = () => found;
  await s.say(chat, text);
}
/** The owner says these one after the other, each in a new talk. */
async function lab(t: TestContext, settles: Settles, ...all: Told[]): Promise<CaptureLab> {
  const s = captureLab(t);
  s.settles = settles;
  for (const told of all) await tell(s, s.chat(), told);
  return s;
}
const one = (s: CaptureLab, value: string): Fact =>
  s.facts(`value = '${value}'`)[0] ?? assert.fail(`no row "${value}"`);
const blockFor = async (s: CaptureLab, question: string): Promise<string> => {
  const { items, isCut } = await s.find(question);
  return blockOf(items, 'UTC', isCut);
};

// -- Who reads a value outside recall

const AIRPORT: TaskInput = { name: 'home airport', type: 'airport', required: true };
const airport = (s: CaptureLab): unknown =>
  s.store.readTx((r) =>
    resolveInputs(
      r,
      { title: 'Flight search', inputs: [AIRPORT] },
      { bot: 'one', space: 'work', threadId: 'thr_none', runId: 'run_none', at: s.clock.now() },
    ),
  );
const signed = (s: CaptureLab): string | null => s.store.readTx((r) => ownerName(r, null, s.clock.now()));
const FIRST: Told = [
  'My home airport is Porto. My name is Dana.',
  fact('home_airport', 'Porto'),
  fact('name', 'Dana'),
];
const THEN: Told = [
  'My home airport is Lisbon. My name is Robin.',
  fact('home_airport', 'Lisbon', { updates: row('Porto') }),
  fact('name', 'Robin', { updates: row('Dana') }),
];
const taken = (value: string, more: JsonObject = {}): JsonObject => ({
  inputs: [{ name: 'home airport', value, from: 'memory', ...more }],
  missing: [],
});

test('now.newest: a task and a signature go by what the owner said last, and the task knows that it is not settled', async (t) => {
  const before = await lab(t, NOT_SAID, FIRST);
  assert.deepEqual([airport(before), signed(before)], [taken('Porto'), 'Dana']);
  for (const [settles, isOpen] of [
    [NOT_SAID, true],
    [() => new Error('nobody answers'), true],
    [settled, false],
  ] as [Settles, boolean][]) {
    const s = await lab(t, settles, FIRST, THEN);
    assert.deepEqual(airport(s), taken('Lisbon', isOpen ? { isOpen: true } : {}), String(isOpen));
    assert.equal(signed(s), 'Robin');
  }
});

test('now.later: what holds only from a day to come is not taken before it', async (t) => {
  const s = await lab(
    t,
    (_, quote) => ({ answer: 'later', from: '2027-05-01', quote }),
    ['My home airport is Porto', fact('home_airport', 'Porto')],
    [
      'From 2027-05-01 on my home airport is Lisbon',
      fact('home_airport', 'Lisbon', { updates: row('Porto') }),
    ],
  );
  assert.deepEqual(airport(s), taken('Porto'));
  s.clock.set(Date.parse('2027-05-02T12:00:00Z') - s.clock.now());
  // As in recall: from that day on it is the first of the two, and the owner has not said that the other is over.
  assert.deepEqual(airport(s), taken('Lisbon', { isOpen: true }));
});

test('now.lesser: what somebody else says is measured by what the owner said last, not by the older row', async (t) => {
  const s = await lab(t, NOT_SAID, FIRST, THEN);
  const { subject, scope, space, kind } = one(s, 'Lisbon');
  const says = (value: string) =>
    s.keep({ ...{ subject, scope, space, kind, value, predicate: 'home_airport' }, origin: 'agent' });
  const same = says('Lisbon');
  assert.deepEqual([same.status, same.id], ['duplicate', one(s, 'Lisbon').id]);
  const other = says('Faro');
  assert.equal(other.status, 'queued');
  const about = { ...s.fact({ subject, scope, space, value: 'Faro', predicate: 'home_airport' }) };
  assert.equal(s.store.readTx((r) => s.ledger.against(r, about))?.value, 'Lisbon');
});

// -- What a talk keeps when its words leave the prompt

const keptIn = (s: CaptureLab, threadId: string): string =>
  s.store.readTx((r) => keptOf(r, s.retriever, contextOf({ threadId })).text);

test('now.kept: nothing that is in force gets lost with the words of a talk', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const flight = (value: string, more: JsonObject = {}): JsonObject =>
    item({ subject: 'our flight', predicate: 'number', value, ...more });
  await tell(s, chat, ['Our flight is KL1234', flight('KL1234')]);
  await tell(s, chat, ['Our flight is the late one', flight('the late one', { updates: row('KL1234') })]);
  const kept = keptIn(s, chat);
  assert.match(kept, /not settled: [^|]*"the late one"[^|]* or [^|]*"KL1234"/);
  assert.equal(kept.split('\n').length, 1, 'both in one line');

  // What was decided here and changed in another talk.
  const launch = (value: string, more: JsonObject = {}): JsonObject =>
    item({ kind: 'decision', subject: 'the launch', predicate: 'decision', value, ...more });
  s.settles = settled;
  await tell(s, chat, ['We launch on 4 May', launch('on 4 May')]);
  await tell(s, s.chat(), [
    'We launch on 9 June instead of 4 May',
    launch('on 9 June', { updates: row('on 4 May') }),
  ]);
  assert.match(keptIn(s, chat), /9 June/);
});

// -- What an answer of the model may end

test('settled.clause: words that stand in a message by chance end nothing, and a whole clause that says it does', async (t) => {
  const said = 'Lena wants to rent my flat in Leeds';
  for (const [quote, isEnded] of [
    ['to', false],
    ['my', false],
    ['in Leeds', false],
    ['my flat in Leeds', false],
    [said, true],
  ] as const) {
    const s = await lab(
      t,
      () => isOver(quote),
      ['I live in Porto', lives('Porto')],
      [said, lives('Leeds', 'Porto')],
    );
    assert.equal(one(s, 'Porto').validTo !== null, isEnded, quote);
    if (!isEnded) assert.match(await blockFor(s, 'Where do I live?'), /not settled: /, quote);
  }
  // A clause that says something else is no word about this one.
  const s = await lab(
    t,
    () => isOver('I had lunch with Pim'),
    ['I live in Porto', lives('Porto')],
    ['I had lunch with Pim. My sister looks at a house in Leeds.', lives('Leeds', 'Porto')],
  );
  assert.equal(one(s, 'Porto').validTo, null);
});

test('settled.day: a day that the owner did not name is none, and the change stays unsettled', async (t) => {
  const salary = (value: string, more: JsonObject = {}): JsonObject => grave('salary', value, more);
  const change = (said: string, from: string) =>
    lab(
      t,
      (_, quote) => ({ answer: 'later', from, quote }),
      ['My salary is €3000', salary('€3000')],
      [said, salary('€4200', { updates: row('€3000') })],
    );
  for (const from of ['2099-01-01', '2027-05-01']) {
    const s = await change('My salary is €4200 now', from);
    const { items } = await s.find('What is my salary?');
    assert.equal(items[0]?.value, '€4200', from);
    assert.match(blockOf(items, 'UTC'), /not settled: "€4200" said on [^|]* or "€3000" said on /, from);
    assert.doesNotMatch(blockOf(items, 'UTC'), new RegExp(from));
  }
  const s = await change('From 1 May 2027 on my salary is €4200', '2027-05-01');
  const block = await blockFor(s, 'What is my salary?');
  assert.match(block, /"€3000"/);
  assert.match(block, /from 2027-05-01 on/);
});

test('settled.own_health: what holds one at a time counts at once when the owner says it of themself, and can be undone', async (t) => {
  const therapist = (value: string, more: JsonObject = {}): JsonObject =>
    grave('doctor/therapist', value, more);
  const now = 'My therapist is Dr Hollander now';
  const next = (more: JsonObject = {}): JsonObject =>
    therapist('Dr Hollander', { updates: row('Ines Okoro'), ...more });
  const s = await lab(t, settled, ['My therapist is Ines Okoro', therapist('Ines Okoro')], [now, next()]);
  assert.equal(one(s, 'Ines Okoro').supersededBy, one(s, 'Dr Hollander').id);
  assert.deepEqual([one(s, 'Dr Hollander').validTo, s.cards()], [null, []]);
  // One line tells it, with an undo.
  const [line] = s.notices();
  s.store.tx((tx) => unsettle(tx, s.ledger, line?.id ?? ''));
  // Undo restores a copy alongside the replacement. The original stays in the history.
  assert.deepEqual(
    s
      .facts('valid_to IS NULL')
      .map((f) => f.value)
      .sort(),
    ['Dr Hollander', 'Ines Okoro'],
  );
  assert.equal(s.cards().length, 1);

  const weighs = (value: string, more: JsonObject = {}): JsonObject => grave('weight', value, more);
  const w = await lab(
    t,
    settled,
    ['I weigh 82 kilos', weighs('82 kilos')],
    ['I weigh 80 kilos now', weighs('80 kilos', { updates: row('82 kilos') })],
  );
  assert.equal(one(w, '82 kilos').supersededBy, one(w, '80 kilos').id);
  assert.deepEqual(w.cards(), []);

  // Words that do not say it, and somebody else, still bring the one card.
  const her = { subject: 'Mara' };
  for (const [settles, first, then] of [
    [NOT_SAID, ['My therapist is Ines Okoro', therapist('Ines Okoro')], [now, next()]],
    [
      settled,
      ["Mara's therapist is Ines Okoro", therapist('Ines Okoro', her)],
      ["Mara's therapist is Dr Hollander now", next(her)],
    ],
  ] as [Settles, Told, Told][]) {
    const x = await lab(t, settles, first, then);
    assert.deepEqual([one(x, 'Ines Okoro').validTo, x.cards().length], [null, 1], then[0]);
  }
});

test('settled.theirs: an illness, a treatment and what nobody knows the kind of end by the owner alone', async (t) => {
  for (const [first, then] of [
    [
      ['I go to dialysis', grave('therapy', 'dialysis')],
      [
        'I no longer go to dialysis',
        grave('therapy', '', {
          ...{ stance: 'denied', span: 'I no longer go to dialysis', updates: row('dialysis') },
        }),
      ],
    ],
    [
      ['I get migraines', grave('condition', 'migraines')],
      ['I had a stroke', grave('condition', 'a stroke', { updates: row('migraines') })],
    ],
  ] as [Told, Told][]) {
    const s = await lab(t, settled, first, then);
    const [old] = s.facts("value <> '(none)'");
    assert.equal(old?.value, first[1]?.['value']);
    assert.equal(old?.validTo, null, then[0]);
    assert.deepEqual(s.overs, [], `${then[0]}: the model is not even asked`);
  }
});

test('settled.guards: health is kept from the question, and from its answer too', async (t) => {
  const s = await lab(t, NOT_SAID, ['I get migraines', grave('condition', 'migraines')]);
  const migraines = one(s, 'migraines');
  const words = 'I had a stroke';
  const from = { message: 'msg_9', place: { start: 0, end: words.length } };
  const decision = (of: Fact): Decision =>
    ({
      ...{ do: 'keep', kind: 'fact', subject: 'owner', predicate: 'condition', value: 'a stroke' },
      ...{ quote: words, start: 0, end: words.length, sensitive: true, unsure: false, past: false },
      ...{ byBot: false, of: [of], from },
    }) as unknown as Decision;
  const today = '2026-12-27';
  const endedBy = (of: Fact): unknown =>
    settledBy([decision(of)], new Map([[of.id, { answer: 'settled', from: '', quote: words }]]), {
      words,
      today,
    }).map((d) => (d as { settled?: unknown }).settled);
  // The same row about something else, to show that nothing but its kind keeps it.
  const plain = { ...migraines, predicate: 'lives_in', sensitive: false };
  assert.deepEqual([toSettle([decision(plain)], [plain]).length, endedBy(plain)], [1, [[plain.id]]]);
  for (const predicate of ['condition', 'doctor/therapist', 'therapy']) {
    const theirs = { ...migraines, predicate, sensitive: true };
    assert.deepEqual(toSettle([decision(theirs)], [theirs]), [], predicate);
    assert.deepEqual(endedBy(theirs), [undefined], predicate);
  }
});

test('settled.undo_own: the value that stood beside another comes back about what it was said of', async (t) => {
  const s = await lab(
    t,
    NOT_SAID,
    ['I take 5 mg Quokkaril every day', grave('medication/quokkaril', '5 mg Quokkaril')],
    [
      'The dose of Quokkaril is 10 mg now',
      grave('dose', '10 mg', { subject: 'Quokkaril', updates: row('5 mg Quokkaril every day') }),
    ],
  );
  const open = (): string[][] =>
    s
      .facts("valid_to IS NULL AND value <> '(none)'")
      .map((f) => [f.subject, f.value])
      .sort();
  const both = open();
  assert.deepEqual(both, [
    ['Quokkaril', 'The dose of Quokkaril is 10 mg now'],
    ['owner', '5 mg Quokkaril every day'],
  ]);
  const [card] = s.cards();
  const [yes = ''] = (card?.body['options'] ?? []) as string[];
  await s.tap(card?.id ?? '', yes);
  assert.ok(!open().some(([, value]) => value === '5 mg Quokkaril every day'), JSON.stringify(open()));
  const [notice] = s.notices();
  s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
  assert.deepEqual(open(), both);
});

// -- What is shown of many

test('settled.asked_for: the one that the question names is among those that are told', async (t) => {
  const cities = ['Porto', 'York', 'Leeds', 'Bonn'];
  const moves = (all: string[]): Told[] =>
    all.map((city, n) => [`I live in ${city}`, lives(city, all[n - 1])]);
  const past = await lab(t, settled, ...moves(cities));
  const block = await blockFor(past, 'When did I live in Porto?');
  assert.match(block, /earlier: [^|]*"Porto" said on \d{4}-\d{2}-\d{2}/);
  assert.match(block, /"Bonn"/);

  const s = await lab(t, NOT_SAID, ...moves([...cities, 'Rome', 'Oslo', 'Faro', 'Turin']));
  assert.match(await blockFor(s, 'Do I live in Porto?'), /not settled: [^|]*"Porto" said on /);
});

test('settled.old_clause: the quote may name the old value in the sentence of the new one', async (t) => {
  for (const [words, quote, ends] of [
    ['I left Halden and joined Birch', 'I left Halden', true],
    ['Ich verließ Halden und arbeite bei Birch', 'Ich verließ Halden', true],
    ['I had lunch at Halden. My sister joined Birch.', 'I had lunch at Halden', false],
    ['I left Halden and joined Birch', 'left Halden', false],
  ] as const) {
    const s = await lab(
      t,
      () => isOver(quote),
      ['I work at Halden', fact('works_at', 'Halden')],
      [words, fact('works_at', 'Birch', { updates: row('Halden') })],
    );
    assert.equal(one(s, 'Halden').validTo !== null, ends, quote);
  }
});

test('settled.local_day: a date in another sentence cannot postpone this change', async (t) => {
  for (const quote of ['My salary is €4200 now', 'My salary is €4200 now. I fly on 1 May 2027.']) {
    const s = await lab(
      t,
      () => ({ answer: 'later', from: '2027-05-01', quote }),
      ['My salary is €3000', grave('salary', '€3000')],
      ['My salary is €4200 now. I fly on 1 May 2027.', grave('salary', '€4200', { updates: row('€3000') })],
    );
    const block = await blockFor(s, 'What is my salary?');
    assert.doesNotMatch(block, /from 2027-05-01 on/);
    assert.match(block, /not settled: "€4200"/);
  }
});

test('settled.protected: an unknown protected kind cannot be dated by a model answer', async (t) => {
  const s = await lab(t, NOT_SAID, ['My reserve is amber', grave('reserve_kind', 'amber')]);
  const old = one(s, 'amber');
  const words = 'My reserve is blue from 1 May 2027';
  const d = {
    ...{ do: 'keep', kind: 'fact', subject: 'owner', predicate: old.predicate, value: 'blue' },
    ...{ quote: words, sensitive: true, unsure: false, past: false, byBot: false, of: [old] },
  } as unknown as Decision;
  assert.deepEqual(toSettle([d], [old]), []);
  for (const answer of ['settled', 'later'] as const) {
    const verdict = { answer, from: '2027-05-01', quote: words };
    const turn = { words, today: '2026-12-27' };
    assert.deepEqual(settledBy([d], new Map([[old.id, verdict]]), turn), [d]);
  }
});

test('settled.repeated_place: another trip to the same city cannot date an airport change', async (t) => {
  const change = 'My home airport is Lisbon now.';
  const trip = 'My sister flies to Lisbon on 1 May 2027.';
  for (const quote of [trip, `${change} ${trip}`]) {
    const s = await lab(
      t,
      () => ({ answer: 'later', from: '2027-05-01', quote }),
      ['My home airport is Porto', fact('home_airport', 'Porto')],
      [`${change} ${trip}`, fact('home_airport', 'Lisbon', { span: change, updates: row('Porto') })],
    );
    assert.deepEqual(airport(s), taken('Lisbon', { isOpen: true }), quote);
  }
});

test('settled.other_clause: a trip in the same sentence cannot delay a present correction', async (t) => {
  const change = 'My home airport is Lisbon now';
  const words = `${change} and my sister flies to Lisbon on 1 May 2027`;
  for (const quote of [change, words]) {
    const s = await lab(
      t,
      () => ({ answer: 'later', from: '2027-05-01', quote }),
      ['My home airport is Porto', fact('home_airport', 'Porto')],
      [words, fact('home_airport', 'Lisbon', { span: change, updates: row('Porto') })],
    );
    assert.deepEqual(airport(s), taken('Lisbon', { isOpen: true }), quote);
  }
});
