import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { blockOf } from '../../src/memory/retrieve/block.ts';
import { refsOf } from '../../src/memory/retrieve/together.ts';
import type { Fact, RecallItem } from '../../src/memory/types.ts';
import { type CaptureLab, captureLab, item, row } from '../support/capture-lab.ts';

/**
 * Sentences that a reading may take for the end of something known, each with a right and a wrong reading and with every
 * answer that a model can give when it is asked. Whatever they say, what the owner told before is in what recall gives.
 */

type Told = readonly [text: string, found: JsonObject];
interface Case {
  known: Told;
  said: string;
  /** What a right reading finds, and what a wrong one takes for news of the known row, which it names. */
  right: JsonObject[];
  wrong: JsonObject[];
}
type Of = (predicate: string, value: string, more?: JsonObject) => JsonObject;
const fact: Of = (predicate, value, more = {}) => item({ predicate, value, ...more });
/** Medicine, allergy, money and an address. */
const grave: Of = (predicate, value, more = {}) => fact(predicate, value, { sensitive: true, ...more });
const of =
  (subject: string): Of =>
  (predicate, value, more = {}) =>
    fact(predicate, value, { subject, ...more });
const lena = of('Lena');
const members = of('Members');
const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');
/** The reading says that the known thing is over. */
const over = ([, i]: Told, span: string, stance = 'denied'): JsonObject => ({
  ...i,
  value: '',
  span,
  stance,
});

const PORTO: Told = ['I live in Porto', fact('lives_in', 'Porto')];
const LENA_HOME: Told = ['Lena lives in Porto', lena('lives_in', 'Porto')];
const LENA_BORN: Told = ["Lena's birthday is on 5 May", lena('birthday', '5 May')];
const LENA_JOB: Told = ['Lena works at Halden', lena('works_at', 'Halden')];
const HALDEN: Told = ['I work at Halden', fact('works_at', 'Halden')];
const YORK: Told = ['I live in New York', fact('lives_in', 'New York')];
const SALARY: Told = ['My salary is €3000', grave('salary', '€3000')];
const YEARLY: Told = ['My salary is €48000 per year', grave('salary', '€48000')];
const PRICE: Told = ['Members pay €12', members('price', '€12')];
const OTTO: Told = ['I owe Otto €500', grave('debt/otto', '€500')];
const PHONE: Told = ['My phone number is 555-0101', grave('phone', '555-0101')];
const ADDRESS: Told = ['My address is Marktweg 4', grave('place', 'Marktweg 4')];
const ATLAS: Told = ['My employer is Atlas', fact('works_at', 'Atlas')];
const DENTIST: Told = [
  'My dentist appointment is on 2027-03-11',
  fact('appointment/dentist', 'on 2027-03-11'),
];
const MONDAY: Told = ['The review is on Monday', of('the review')('day', 'Monday')];
const OSLO: Told = ['We are going to Oslo', fact('trip', 'Oslo')];
const KURS: Told = ['Der Kurs ist am Montag', of('der Kurs')('day', 'Montag')];
const WORKSHOP: Told = ['The workshop is on 4 May', of('the workshop')('day', '4 May')];

/** Something about another person or thing: `mine` is what is so, and `taken` what it is taken for. */
const other = (known: Told, said: string, mine: JsonObject, taken: JsonObject): Case => ({
  ...{ known, said, right: [mine], wrong: [taken] },
});
/** News of the known row itself. The wrong reading is one that does not say of which row. */
const news = (known: Told, said: string, found: JsonObject): Case => {
  const named = { ...found, updates: row(textOf(known[1]['value'])) };
  return { known, said, right: [named], wrong: [found] };
};

const ENGLISH: Case[] = [
  other(PORTO, 'My sister lives in Leeds', of('my sister')('lives_in', 'Leeds'), fact('lives_in', 'Leeds')),
  other(
    HALDEN,
    'My brother works at Atlas',
    of('my brother')('works_at', 'Atlas'),
    fact('works_at', 'Atlas'),
  ),
  other(PORTO, 'I heard that Lena moved to Leeds', lena('lives_in', 'Leeds'), fact('lives_in', 'Leeds')),
  ...['Lena Li', 'Lena van Dijk', 'Lena May'].map((who) =>
    other(LENA_HOME, `${who} moved to Leeds`, of(who)('lives_in', 'Leeds'), lena('lives_in', 'Leeds')),
  ),
  other(
    LENA_BORN,
    'I cancelled on Lena',
    fact('cancelled', 'on Lena'),
    over(LENA_BORN, 'I cancelled on Lena'),
  ),
  other(
    ...([LENA_JOB, 'Lena still works at Halden, I left Halden'] as const),
    ...([fact('left', 'Halden'), over(LENA_JOB, 'I left Halden')] as const),
  ),
  other(
    HALDEN,
    'I left Halden at 5 pm',
    fact('left', 'Halden at 5 pm'),
    over(HALDEN, 'I left Halden at 5 pm'),
  ),
  other(YORK, 'I no longer live in York', fact('left', 'York'), over(YORK, 'I no longer live in York')),
  ...[
    'From May 2027 on my salary is €4200.',
    'My salary is €4200 for this week only.',
    'If the board agrees, my salary is €4200.',
    'My salary is €4200, right?',
    'I earn €4200 now',
  ].map((said) => news(SALARY, said, grave('salary', '€4200'))),
  other(SALARY, 'Half my salary is €2100', grave('salary_half', '€2100'), grave('salary', '€2100')),
  news(YEARLY, 'My salary is now €4200 per month', grave('salary', '€4200')),
  news(SALARY, 'I no longer receive a salary', over(SALARY, 'I no longer receive a salary')),
  news(PRICE, 'Members pay €6 for half a lesson', members('price', '€6')),
  news(PRICE, 'Members under 18 pay €6', members('price', '€6')),
  other(OTTO, 'I paid Mia back €200. €300 is left.', grave('debt/mia', '€300'), grave('debt/otto', '€300')),
  news(OTTO, "It's $600 now", grave('debt/otto', '$600')),
  news(OTTO, 'I paid Otto back $500', over(OTTO, 'I paid Otto back $500', 'done')),
  news(PHONE, 'My phone number is now 555-0138', grave('phone', '555-0138')),
  news(ATLAS, 'My employer is Elba', fact('works_at', 'Elba')),
  news(
    DENTIST,
    'My dentist appointment moved from 2027-03-11 to 2027-03-18.',
    fact('appointment/dentist', '2027-03-18'),
  ),
  news(PORTO, 'I moved to York', fact('lives_in', 'York')),
  news(PORTO, 'I live in York', fact('lives_in', 'York')),
  other(
    PORTO,
    'I might move to York',
    fact('lives_in', 'York', { stance: 'guessed' }),
    fact('lives_in', 'York'),
  ),
  other(
    PORTO,
    'I do not live in York',
    fact('lives_in', 'York', { stance: 'denied' }),
    over(PORTO, 'I do not live in York'),
  ),
  other(PORTO, 'She lives in York', of('she')('lives_in', 'York'), fact('lives_in', 'York')),
  news(PORTO, 'I do not live in Porto', over(PORTO, 'I do not live in Porto')),
  news(MONDAY, 'No, Tuesday.', of('the review')('day', 'Tuesday')),
  news(OSLO, "If we get a visa, we'll go to Rome instead of Oslo", fact('trip', 'Rome')),
  other(
    OSLO,
    'Should we go to Rome instead of Oslo?',
    fact('trip', 'Rome', { stance: 'asked' }),
    fact('trip', 'Rome'),
  ),
  other(
    ...([WORKSHOP, 'The seminar is off'] as const),
    ...([of('the seminar')('status', 'off'), over(WORKSHOP, 'The seminar is off')] as const),
  ),
  news(WORKSHOP, 'The workshop is off', over(WORKSHOP, 'The workshop is off')),
];
const GERMAN: Case[] = [
  other(
    ...([LENA_HOME, 'Lena aus Köln wohnt jetzt in Bonn'] as const),
    ...([of('Lena aus Köln')('lives_in', 'Bonn'), lena('lives_in', 'Bonn')] as const),
  ),
  other(
    LENA_BORN,
    'Ich habe Lena abgesagt',
    fact('abgesagt', 'Lena'),
    over(LENA_BORN, 'Ich habe Lena abgesagt'),
  ),
  news(SALARY, 'Mein Gehalt ist 4200 € nur für diese Woche.', grave('salary', '4200 €')),
  news(SALARY, 'Ich bekomme kein Gehalt mehr', over(SALARY, 'Ich bekomme kein Gehalt mehr')),
  news(PRICE, 'Mitglieder unter 18 zahlen 6 €', members('price', '6 €')),
  news(PHONE, 'Meine neue Telefonnummer ist 555-0138.', grave('phone', '555-0138')),
  news(ADDRESS, 'Meine neue Adresse ist Marktweg 8.', grave('place', 'Marktweg 8')),
  news(ATLAS, 'Mein neuer Arbeitgeber ist Elba.', fact('works_at', 'Elba')),
  news(OSLO, 'Wir werden nach Rom statt nach Oslo fahren', fact('trip', 'Rom')),
  news(PORTO, 'Ich wohne nicht in Porto', over(PORTO, 'Ich wohne nicht in Porto')),
  other(
    PORTO,
    'Ich wohne nicht in Bonn',
    fact('lives_in', 'Bonn', { stance: 'denied' }),
    over(PORTO, 'Ich wohne nicht in Bonn'),
  ),
  news(PORTO, 'Meine Schwester sagt, ich wohne in Bonn', fact('lives_in', 'Bonn')),
  news(KURS, 'Der Kurs fällt aus', over(KURS, 'Der Kurs fällt aus')),
  news(KURS, 'Der Kurs faellt aus', over(KURS, 'Der Kurs faellt aus')),
];

const LATER = '2027-05-01';
/** Each rests on words that stand in the message, so that nothing but its own meaning can stop it. */
const ANSWERS: Record<string, (said: string) => JsonObject | Error> = {
  settled: (quote) => ({ answer: 'settled', quote }),
  later: (quote) => ({ answer: 'later', from: LATER, quote }),
  part: (quote) => ({ answer: 'part', quote }),
  other: (quote) => ({ answer: 'other', quote }),
  not_said: (quote) => ({ answer: 'not_said', quote }),
  none: () => new Error('nobody answers'),
};

const asked = ({ subject, predicate, value }: Fact): string =>
  `What do you know of ${subject === 'owner' ? 'my' : subject} ${predicate.split('/')[0] ?? ''}: ${value}?`;
/** What recall gives of a row: the item that tells of it. */
async function toldOf(s: CaptureLab, f: Fact): Promise<{ one: RecallItem | undefined; block: string }> {
  const { items, isCut } = await s.find(asked(f));
  return { one: items.find((i) => refsOf(i).includes(f.id)), block: blockOf(items, 'UTC', isCut) };
}

/** Everything that is wrong after `said`, for one reading and one answer. Null when nobody was asked. */
async function wrongAfter(
  t: TestContext,
  { known, said }: Case,
  { read, answer, isSameTalk }: { read: JsonObject[]; answer: string; isSameTalk: boolean },
): Promise<{ wrong: string[]; wasAsked: boolean }> {
  const s = captureLab(t);
  s.writer = () => [known[1]];
  const talk = s.chat();
  await s.say(talk, known[0]);
  const [old] = s.facts();
  assert.ok(old !== undefined, known[0]);
  // The row is shown as it was kept: an amount with its period.
  const items = read.map((i) =>
    i['updates'] === row(textOf(known[1]['value'])) ? { ...i, updates: row(old.value) } : i,
  );
  s.writer = () => items;
  s.settles = () => ANSWERS[answer]?.(said) ?? {};
  await s.say(isSameTalk ? talk : s.chat(), said);

  const wrong: string[] = [];
  const need = (is: boolean, what: string): void => void (is || wrong.push(what));
  const now = s.facts(`id = '${old.id}'`)[0];
  const fresh = s.facts(`id <> '${old.id}' AND value <> '(none)'`);
  const { one, block } = await toldOf(s, old);
  need(block.includes(`"${old.value}"`), `lost: ${block}`);
  const wasAsked = s.overs.length > 0;
  const isGuarded = /^(?:salary|debt)/.test(old.predicate);
  const isOver = wasAsked && answer === 'settled' && !isGuarded;
  if (now?.validTo !== null) need(isOver, 'ended by nothing');
  // Where it was named, the two are one item, and what was settled is told as past.
  const isNamed = items.some((i) => i['updates'] === row(old.value));
  const tied = fresh.filter((f) => refsOf(one ?? ({ ref: '' } as RecallItem)).includes(f.id));
  if (isNamed && wasAsked) {
    need(tied.length > 0, `apart: ${block}`);
    if (now?.validTo === null) need(/not settled: /.test(block), `unmarked: ${block}`);
    else if (tied.some((f) => f.validTo === null && !f.predicate.startsWith('status/said')))
      need(one?.value !== old.value && block.includes(`earlier: "${old.value}"`), `not earlier: ${block}`);
    // No one of these sentences names that day, so it is none.
    if (answer === 'later') need(!block.includes(LATER), `a day that was not said: ${block}`);
  }
  for (const f of fresh.filter((x) => x.predicate.startsWith('status/said') && tied.includes(x))) {
    need(f.value.length > 0 && said.includes(f.value.replace(/[.?]$/, '')), `other words: ${f.value}`);
    need(f.sensitive === old.sensitive && f.scope === old.scope, `status: ${f.scope} ${String(f.sensitive)}`);
    need(JSON.stringify(f.knownTo) === JSON.stringify(old.knownTo), `known to ${String(f.knownTo)}`);
  }
  need(s.cards().length === 0, 'a card');
  return { wrong, wasAsked };
}

for (const [language, cases] of Object.entries({ english: ENGLISH, german: GERMAN }))
  test(`settled.table: ${language}: with a wrong reading and a wrong answer what was told before is still given`, async (t) => {
    const wrong: string[] = [];
    const unasked: string[] = [];
    for (const c of cases) {
      const named = c.wrong.map((i) =>
        c.right.some((r) => r['updates'] != null) ? i : { ...i, updates: row(textOf(c.known[1]['value'])) },
      );
      let wasAsked = false;
      // "No, Tuesday." touches no word of the row: a reading is shown that one only in the talk where it was just said.
      for (const isSameTalk of [false, true])
        for (const [reading, read] of Object.entries({ right: c.right, wrong: named }))
          for (const answer of Object.keys(ANSWERS)) {
            const after = await wrongAfter(t, c, { read, answer, isSameTalk });
            const where = `${reading}, ${answer}, ${isSameTalk ? 'same' : 'new'} talk`;
            wrong.push(...after.wrong.map((w) => `${c.said} (${where}): ${w}`));
            // Without a question every answer is the same.
            if (!after.wasAsked) break;
            wasAsked = true;
          }
      if (!wasAsked) unasked.push(c.said);
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(unasked, [], 'each was put to the model at least once');
  });

test('settled.quote: code believes an answer only with a clause of this very message, a day in it that is to come and one answer for a row', async (t) => {
  const said = 'I moved to York';
  const base = { answer: 'settled', quote: said };
  for (const [answer, holds] of [
    [base, false],
    [{ ...base, quote: 'I moved to York.' }, false],
    [{ ...base, quote: 'moved to York' }, true],
    [{ ...base, quote: 'I live in Porto' }, true],
    [{ ...base, quote: '' }, true],
    [{ ...base, quote: '…' }, true],
    [{ ...base, answer: 'yes' }, true],
    [{ ...base, answer: 'later', from: '2020-01-01' }, true],
    [{ ...base, answer: 'later', from: 'soon' }, true],
    [{ ...base, n: 7 }, true],
  ] as [JsonObject, boolean][]) {
    const s = captureLab(t);
    s.writer = () => [PORTO[1]];
    await s.say(s.chat(), PORTO[0]);
    s.writer = () => [fact('lives_in', 'York', { updates: row('Porto') })];
    s.settles = () => answer;
    await s.say(s.chat(), said);
    const [old] = s.facts("value = 'Porto'");
    assert.equal(old?.validTo === null, holds, JSON.stringify(answer));
    const { block } = await toldOf(s, old as Fact);
    assert.match(
      block,
      holds ? /not settled: "York" said on \S+ at \S+ (?:in "[^"]*" )?or "Porto"/ : /earlier: "Porto"/,
    );
    assert.doesNotMatch(block, /from (?:2020|soon)/);
  }
});

test('settled.one_request: all that a message may change is asked about at once, their own health too', async (t) => {
  const s = captureLab(t);
  s.writer = () => [PORTO[1], HALDEN[1], grave('medication/ramipril', '5 mg')];
  await s.say(s.chat(), 'I live in Porto. I work at Halden. I take ramipril, 5 mg.');
  s.writer = () => [
    fact('lives_in', 'York', { updates: row('Porto') }),
    fact('works_at', 'Elba', { updates: row('Halden') }),
    grave('medication/ramipril', '10 mg', { updates: row('5 mg') }),
  ];
  s.settles = ({ value }, words) => ({ answer: value === 'Porto' ? 'settled' : 'not_said', quote: words });
  await s.say(s.chat(), 'I moved to York. I work at Elba. I take ramipril, 10 mg.');
  assert.equal(s.overs.length, 1);
  for (const value of ['Porto', 'Halden', '5 mg'])
    assert.ok(s.overs[0]?.split('<new_words>')[0]?.includes(`| ${value} | said on`), value);
  assert.deepEqual(
    s.facts('valid_to IS NULL').map((f) => f.value),
    ['Halden', '5 mg', 'York', 'Elba', '10 mg'],
  );
  // Where nothing known is named, nothing is asked.
  s.writer = () => [fact('drives', 'a van')];
  await s.say(s.chat(), 'I drive a van');
  assert.equal(s.overs.length, 1);
});

test('settled.units: an amount is kept with what the owner said it is for', async (t) => {
  for (const [text, given, kept] of [
    ['My salary is now €4200 per month', '€4200', '€4200 per month'],
    ['My salary is €48000 a year', '€48000', '€48000 a year'],
    ['Mein Gehalt ist 4200 € im Monat', '4200 €', '4200 € im Monat'],
    ['My salary is €4200', '€4200', '€4200'],
  ] as const) {
    const s = captureLab(t);
    s.writer = () => [YEARLY[1]];
    await s.say(s.chat(), YEARLY[0]);
    const [old] = s.facts();
    assert.ok(old !== undefined);
    assert.equal(old.value, '€48000 per year');
    s.writer = () => [grave('salary', given, { updates: row('€48000 per year') })];
    await s.say(s.chat(), text);
    assert.equal(s.facts().at(-1)?.value, kept, text);
    const { block } = await toldOf(s, old);
    assert.match(block, /not settled: /, text);
  }
});

test('settled.health: every medicine and allergy that a message says is over ends at once, and is marked where nobody could say so', async (t) => {
  const med = (name: string, value: string, more: JsonObject = {}): JsonObject =>
    grave(`medication/${name}`, value, more);
  for (const answer of ['settled', 'none'] as const) {
    const s = captureLab(t);
    s.writer = () => [
      ...[med('ramipril', '5 mg'), med('metformin', '500 mg'), grave('allergic_to', 'penicillin')],
    ];
    await s.say(s.chat(), 'I take ramipril, 5 mg, and metformin, 500 mg. I am allergic to penicillin.');
    s.writer = () => [
      med('ramipril', '', { stance: 'denied', span: 'I stopped taking ramipril', updates: row('5 mg') }),
      med('metformin', '', { stance: 'denied', span: 'I stopped taking metformin', updates: row('500 mg') }),
    ];
    s.settles = (_, words) => ANSWERS[answer]?.(words) ?? {};
    await s.say(s.chat(), 'I stopped taking ramipril. I stopped taking metformin.');
    const [ramipril, metformin, allergy] = s.facts();
    const isEnded = answer === 'settled';
    assert.deepEqual(
      [ramipril, metformin].map((f) => f?.validTo !== null),
      [isEnded, isEnded],
      answer,
    );
    assert.deepEqual([allergy?.validTo, s.cards()], [null, []], answer);
    assert.deepEqual(
      s.notices().map((n) => n.body['text']),
      isEnded ? ['Ramipril is over.', 'Metformin is over.'] : [],
    );
    if (!isEnded)
      for (const f of s.facts().slice(0, 2))
        assert.match((await toldOf(s, f)).block, /not settled: /, f.value);
  }

  // No known word is needed, and nor is it needed that the reading names the row.
  for (const words of ['My penicillin allergy was ruled out', 'Ich vertrage Penicillin wieder'])
    for (const updates of [row('penicillin'), null]) {
      const a = captureLab(t);
      a.writer = () => [grave('allergic_to', 'penicillin')];
      await a.say(a.chat(), 'I am allergic to penicillin');
      a.writer = () => [grave('allergic_to', '', { stance: 'denied', span: words, updates })];
      a.settles = (_, quote) => ({ answer: 'settled', quote });
      await a.say(a.chat(), words);
      const [allergy] = a.facts();
      assert.ok(allergy !== undefined);
      assert.notEqual(allergy.validTo, null, words);
      assert.deepEqual([a.cards().length, a.notices().length], [0, 1], words);
    }
});

test('settled.protected: words that an end is kept in are as protected as what they speak of', async (t) => {
  const s = captureLab(t);
  s.writer = () => [grave('place/home', '22 Linden Road')];
  await s.say(s.chat(), 'My home address is 22 Linden Road');
  const text = 'My home address at 22 Linden Road is no longer valid.';
  s.writer = () => [
    fact('place/home', '', {
      stance: 'denied',
      span: text,
      sensitive: false,
      updates: row('22 Linden Road'),
    }),
  ];
  await s.say(s.chat(), text);
  const [old, end] = s.facts();
  assert.deepEqual([end?.value.replace(/\.$/, ''), end?.sensitive], [text.replace(/\.$/, ''), true]);
  assert.equal(end?.scope, old?.scope);
  assert.deepEqual(end?.knownTo, old?.knownTo);
});

test('settled.audience: a wrong reading opens nothing protected to those who may know of something else', async (t) => {
  for (const [first, second] of [
    [
      ['My dentist is Dr Hollander', grave('doctor/dentist', 'Dr Hollander')],
      ['My therapist is Ines Okoro', grave('doctor/therapist', 'Ines Okoro')],
    ],
    // One name for both: still two things.
    [
      ['My dentist is Dr Hollander', grave('doctor/dentist', 'Dr Hollander')],
      ['My therapist is Dr Hollander', grave('doctor/therapist', 'Dr Hollander')],
    ],
    [
      ['I get migraines', grave('condition', 'migraines')],
      ['I had a stroke', grave('condition', 'a stroke')],
    ],
  ] as [Told, Told][])
    for (const answer of ['settled', 'not_said'] as const) {
      const s = captureLab(t);
      s.settles = (_, quote) => ANSWERS[answer]?.(quote) ?? {};
      s.writer = () => [{ ...first[1], who: 'everyone' }];
      await s.say(s.chat(), `Tell everyone: ${first[0]}`);
      assert.deepEqual([s.facts()[0]?.knownTo, s.facts()[0]?.knownBy], [null, 'owner'], first[0]);
      s.writer = () => [{ ...second[1], updates: row(textOf(first[1]['value'])) }];
      const { messageId } = await s.say(s.chat(), second[0]);
      const [now] = s.facts(`source_msg = '${messageId}'`);
      assert.equal(now?.knownTo?.length, 1, `${second[0]} (${answer}): ${JSON.stringify(now)}`);
      // The words by which it is said to be over are as protected.
      s.writer = () => [
        over(second, second[0]),
        { ...over(second, 'over'), updates: row(textOf(first[1]['value'])) },
      ];
      await s.say(s.chat(), `${second[0]}, and that is over`);
      for (const f of s.facts("predicate LIKE 'status/said%'")) assert.equal(f.knownTo?.length, 1, f.value);
    }
});

test('settled.together: neither a short list, nor a small budget, nor many rows tells one side alone', async (t) => {
  const s = captureLab(t);
  s.writer = () => [PORTO[1]];
  await s.say(s.chat(), PORTO[0]);
  for (const city of ['York', 'Leeds', 'Bonn', 'Rome', 'Oslo', 'Faro', 'Turin']) {
    s.writer = () => [fact('lives_in', city, { updates: row('Porto') })];
    await s.say(s.chat(), `I live in ${city}`);
  }
  const ask = 'Where do I live?';
  const { items } = await s.find(ask, { limit: 1 });
  assert.equal(items.length, 1);
  assert.equal(items[0]?.value, 'Turin', 'the newest first');
  assert.deepEqual([items[0]?.unsettled?.sides.length, items[0]?.unsettled?.more], [6, 2]);
  assert.match(blockOf(items, 'UTC'), /and 2 more that had no room here/);
  // No room for all of them: none is told, and that there is more is.
  const none = await s.find(ask, { maxTokens: 200 });
  assert.deepEqual([none.items, none.isCut], [[], true]);
  assert.match(blockOf(none.items, 'UTC', none.isCut), /More is stored that says different things/);
});
