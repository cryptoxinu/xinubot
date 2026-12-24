import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type CaptureLab, captureLab, item, row } from '../support/capture-lab.ts';

/** What ends a row of the owner: the reading names it by its id, and the owner's own words bear that out. */

type Told = readonly [text: string, ...items: JsonObject[]];
type As = (predicate: string, value: string, more?: JsonObject) => JsonObject;
const fact: As = (predicate, value, more = {}) => item({ predicate, value, ...more });
/** Medicine, allergy and money. */
const grave: As = (predicate, value, more = {}) => fact(predicate, value, { sensitive: true, ...more });
const owes = (value: string, more: JsonObject = {}): JsonObject => grave('owes', value, more);
const trip = (value: string, more: JsonObject = {}): JsonObject => fact('trip', value, more);

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Each message in a chat of its own, so that only the rows carry what was said before. */
async function told(t: TestContext, ...messages: Told[]): Promise<CaptureLab> {
  const s = captureLab(t);
  for (const [text, ...items] of messages) {
    s.writer = () => items;
    await s.say(s.chat(), text);
  }
  return s;
}
/** What is in force, without the rows that only say that something is over. */
const open = (s: CaptureLab): string[] =>
  s.facts('valid_to IS NULL').flatMap((f) => (f.value === '(none)' || f.open === false ? [] : [f.value]));

interface Case {
  known: readonly Told[];
  said: string;
  found: JsonObject;
  /** The value of the row that it is about, and whether that one ends when the reading names it. */
  right: string;
  ends: boolean;
  /** Cards when the reading names the right row, and when it names none. */
  cards?: readonly [number, number];
}
const RAMIPRIL: Told = ['I take ramipril, 5 mg', grave('medication/ramipril', '5 mg')];
const MORNING: Told = ['I take 5 mg ramipril in the morning', grave('medication/ramipril', '5 mg')];
const OTTO: Told = ['I owe Otto €300', grave('debt/otto', '€300')];
const PORTO: Told = ['I am going to Porto', trip('Porto')];
const HOME: Told = ['I live in Porto', fact('lives_in', 'Porto')];
const NUTS: Told = ['I am allergic to nuts', grave('allergic_to', 'nuts')];
const SHOE: Told = ['Idris has shoe size 44', fact('size/shoe', '44', { subject: 'Idris' })];

const CASES: Record<string, Case[]> = {
  'one value at a time': [
    {
      known: [HOME],
      said: 'I moved to Lisbon',
      found: fact('lives_in', 'Lisbon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [HOME],
      said: 'Ich wohne jetzt in Lissabon',
      found: fact('lives_in', 'Lissabon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [SHOE],
      said: 'Idris has shoe size 45',
      found: fact('size/shoe', '45', { subject: 'Idris' }),
      right: '44',
      ends: true,
    },
    {
      known: [['The logo is blue', fact('decision/logo', 'blue', { kind: 'decision' })]],
      said: 'The logo is green',
      found: fact('decision/logo', 'green', { kind: 'decision' }),
      ...{ right: 'blue', ends: true },
    },
    {
      known: [RAMIPRIL],
      said: 'I take ramipril, 10 mg',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: true,
      cards: [0, 1],
    },
    {
      known: [RAMIPRIL],
      said: 'My ramipril is 10 mg now',
      found: grave('medication', '10 mg'),
      right: '5 mg',
      ends: true,
      cards: [0, 1],
    },
    {
      known: [RAMIPRIL],
      said: 'Das Ramipril wurde auf 10 mg erhöht',
      found: grave('medication', '10 mg'),
      right: '5 mg',
      ends: true,
      cards: [0, 1],
    },
    {
      known: [OTTO],
      said: 'Otto schulde ich jetzt nur noch €250',
      found: grave('debt/otto', '€250'),
      right: '€300',
      ends: true,
      cards: [0, 1],
    },
  ],
  // N10: something is so now, and the known row is of another thing.
  'now, of another thing': [
    {
      known: [['My son is Noah', fact('son', 'Noah')]],
      said: 'My daughter Lea is seven now',
      found: fact('daughter', 'Lea'),
      right: 'Noah',
      ends: false,
    },
    {
      known: [['Our dog is Rufo', fact('dog', 'Rufo')]],
      said: 'Our cat Mina is six now',
      found: fact('cat', 'Mina'),
      right: 'Rufo',
      ends: false,
    },
    { known: [PORTO], said: 'Lisbon is booked now', found: trip('Lisbon'), right: 'Porto', ends: false },
    {
      known: [['The meeting with Otto is on 2027-03-05', fact('meeting', 'with Otto is on 2027-03-05')]],
      said: 'The dentist is confirmed now, on 2027-03-08',
      found: fact('appointment/dentist', '2027-03-08'),
      ...{ right: 'with Otto is on 2027-03-05', ends: false },
    },
    {
      known: [['My favourite colour is green', fact('favourite/colour', 'green')]],
      said: 'My favourite dish is ramen now',
      found: fact('favourite/dish', 'ramen'),
      ...{ right: 'green', ends: false },
    },
    {
      known: [RAMIPRIL],
      said: 'Metformin is 500 mg now, ramipril stays the same',
      found: grave('medication/metformin', '500 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Metformin is new now, my ramipril stays',
      found: grave('medication', 'Metformin'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'The ibuprofen was changed to paracetamol, the ramipril was not touched',
      found: grave('medication', 'paracetamol'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [['I use Figma for drawing', fact('uses', 'Figma')]],
      said: 'I use Penpot for drawing now',
      found: fact('uses', 'Penpot'),
      right: 'Figma',
      ends: false,
    },
    {
      known: [NUTS],
      said: 'I am allergic to eggs',
      found: grave('allergic_to', 'eggs'),
      right: 'nuts',
      ends: false,
      cards: [1, 0],
    },
    // N16: a row of quite another kind.
    { known: [HOME], said: 'I drive a Volvo', found: fact('drives', 'Volvo'), right: 'Porto', ends: false },
  ],
  'one in the place of another': [
    {
      known: [RAMIPRIL],
      said: 'I take metformin 500 mg instead of ramipril',
      found: grave('medication/metformin', '500 mg'),
      right: '5 mg',
      ends: true,
      cards: [0, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Ich nehme jetzt Metformin statt Ramipril',
      found: grave('medication', 'Metformin'),
      right: '5 mg',
      ends: true,
      cards: [0, 0],
    },
    {
      known: [NUTS],
      said: 'I am allergic not to nuts but to eggs',
      found: grave('allergic_to', 'eggs'),
      right: 'nuts',
      ends: true,
      cards: [0, 0],
    },
    {
      known: [PORTO],
      said: 'We go to Lisbon instead of Porto',
      found: trip('Lisbon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [PORTO],
      said: 'Wir fahren nicht nach Porto, sondern nach Lissabon',
      found: trip('Lissabon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [['I like tea', fact('likes', 'tea')]],
      said: 'I like coffee',
      found: fact('likes', 'coffee'),
      right: 'tea',
      ends: false,
    },
    {
      known: [PORTO],
      said: 'Porto is lovely, and Lisbon is booked',
      found: trip('Lisbon'),
      right: 'Porto',
      ends: false,
    },
  ],
  // N12: two people are never one.
  'somebody else': [
    {
      known: [['Idris is allergic to nuts', grave('allergic_to', 'nuts', { subject: 'Idris' })]],
      said: 'Mika is allergic to nuts now',
      found: grave('allergic_to', 'nuts', { subject: 'Mika' }),
      ...{ right: 'nuts', ends: false },
    },
    {
      known: [SHOE],
      said: 'Mika has shoe size 40 now',
      found: fact('size/shoe', '40', { subject: 'Mika' }),
      right: '44',
      ends: false,
    },
    {
      known: [OTTO],
      said: 'Otto owes me €50',
      found: grave('debt', '€50', { subject: 'Otto' }),
      right: '€300',
      ends: false,
    },
    { known: [OTTO], said: 'Otto owes me €50', found: grave('debt/otto', '€50'), right: '€300', ends: false },
    {
      known: [OTTO],
      said: 'Otto schuldet mir €50',
      found: grave('debt', '€50', { subject: 'Otto' }),
      right: '€300',
      ends: false,
    },
    {
      known: [['Otto owes me €50', grave('debt', '€50', { subject: 'Otto' })]],
      said: 'I owe Otto €300',
      found: grave('debt/otto', '€300'),
      right: '€50',
      ends: false,
    },
    {
      known: [['Hedda is the buyer', fact('role', 'the buyer', { subject: 'Hedda' })]],
      said: 'The buyer is now Jonte Friis',
      found: fact('role', 'buyer', { subject: 'Jonte Friis' }),
      ...{ right: 'the buyer', ends: false },
    },
  ],
  // N13: a part of it, or more of it.
  'a part or an addition': [
    {
      known: [MORNING],
      said: 'I take 10 mg ramipril in the evening',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [['Morgens nehme ich 5 mg Ramipril', grave('medication/ramipril', '5 mg')]],
      said: 'Abends nehme ich 10 mg Ramipril',
      found: grave('medication/ramipril', '10 mg'),
      ...{ right: '5 mg', ends: false, cards: [1, 1] },
    },
    {
      known: [RAMIPRIL],
      said: 'On weekends my ramipril is 10 mg',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [RAMIPRIL],
      said: 'Freitags ist mein Ramipril 10 mg',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [OTTO],
      said: 'I borrowed €50 more from Otto',
      found: grave('debt/otto', '€50'),
      right: '€300',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [OTTO],
      said: 'I also owe Otto €50',
      found: grave('debt/otto', '€50'),
      right: '€300',
      ends: false,
      cards: [0, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Ich nehme auch Metformin, 500 mg',
      found: grave('medication', '500 mg'),
      right: '5 mg',
      ends: false,
      cards: [0, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Zum Ramipril nehme ich jetzt Metformin',
      found: grave('medication', 'Metformin'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [HOME],
      said: 'On weekends I live in Lisbon',
      found: fact('lives_in', 'Lisbon'),
      right: 'Porto',
      ends: false,
    },
    // The day of a change is no part of the week.
    {
      known: [HOME],
      said: 'I moved to Lisbon on Friday',
      found: fact('lives_in', 'Lisbon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [RAMIPRIL],
      said: 'My ramipril was raised to 10 mg this morning',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: true,
      cards: [0, 1],
    },
  ],
};
/** A row of the same kind that none of these sentences is about. */
const OTHERS: Record<string, Told> = {
  medication: ['I take quokkaril, 7 mg', grave('medication/quokkaril', '7 mg')],
  debt: ['I owe Ilse €70', grave('debt/ilse', '€70')],
  trip: ['I am going to Tromsø', trip('Tromsø')],
};

for (const [name, cases] of Object.entries(CASES))
  test(`ending.${name.replaceAll(' ', '_')}`, async (t) => {
    for (const c of cases) {
      const value = c.found['value'] as string;
      for (const reading of ['right', 'wrong', 'none'] as const) {
        const kind = textOf(c.found['predicate']).split('/')[0] ?? '';
        const other = OTHERS[kind];
        if (reading === 'wrong' && other === undefined) continue;
        const known = reading === 'wrong' && other !== undefined ? [...c.known, other] : c.known;
        const s = captureLab(t);
        const chat = s.chat();
        for (const [text, ...items] of known) {
          s.writer = () => items;
          await s.say(chat, text);
        }
        const before = open(s);
        const named =
          reading === 'right' ? c.right : reading === 'wrong' ? textOf(other?.[1]?.['value']) : null;
        s.writer = () => [{ ...c.found, updates: named === null ? null : row(named) }];
        await s.say(chat, c.said);
        if (named !== null) assert.ok(s.requests.at(-1)?.includes(` | ${named}`), 'the reading was shown it');
        const after = open(s);
        const about = `${c.said} (${reading}): ${after.join(' | ')}`;
        const gone = before.filter((v) => !after.includes(v));
        assert.deepEqual(gone, reading === 'right' && c.ends ? [c.right] : [], about);
        assert.ok(
          after.some((v) => v.includes(value)),
          `${about}: the new one is kept`,
        );
        assert.equal(after.length, before.length + (gone.length > 0 ? 0 : 1), about);
        const cards = s.cards().length;
        assert.ok(cards <= 1, about);
        if (reading !== 'wrong') assert.equal(cards, c.cards?.[reading === 'right' ? 0 : 1] ?? 0, about);
        // What ended is history and says what took its place.
        for (const v of gone)
          assert.ok(s.facts(`value = '${v}' AND superseded_by IS NOT NULL`).length === 1, about);
      }
    }
  });

// -- Paid back

const NORA = 'I owe Nora 250 euros for the tickets';
const TICKETS: Told = [`${NORA}.`, owes('250 euros')];
const NORA_DE = 'Ich schulde Nora 250 Euro für die Karten';
const TICKETS_DE: Told = [`${NORA_DE}.`, owes('250 Euro')];
const LUNCH: Told = ['I owe Nora 40 euros for lunch.', owes('40 euros')];
const LUNCH_DE: Told = ['Ich schulde Nora 40 Euro für das Essen.', owes('40 Euro')];
const IDRIS: Told = ['I owe Idris 80 euros for the paint.', grave('debt/idris', '80 euros')];
const LENT: Told = ['Nora owes me 60 euros for the concert.', owes('60 euros', { subject: 'Nora' })];
const LENT_DE: Told = ['Nora schuldet mir 60 Euro für das Konzert.', owes('60 Euro', { subject: 'Nora' })];
const has = (values: readonly string[], amount: string): boolean => values.some((v) => v.includes(amount));

const PAID: Told[] = [
  ["I gave Nora her money back, that's done.", owes("gave Nora her money back, that's done")],
  ["I gave Nora her money back, that's done.", owes("that's done")],
  ['Nora and I are even.', owes('Nora and I are even')],
  ['Nora and I are even now.', owes('even')],
  ['Nora and I are even.', owes('Nora and I are even', { subject: 'Nora' })],
  ['By the way, I finally paid Nora back.', owes('paid Nora back')],
  ['By the way, I finally paid Nora back.', owes('', { stance: 'done', span: 'paid Nora back' })],
  ["I don't owe Nora anything any more.", owes("don't owe Nora anything any more")],
  ['I no longer owe Nora anything.', owes('', { stance: 'denied', span: 'no longer owe Nora anything' })],
  ['I met Nora at the station. Gave her the money back.', owes('Gave her the money back')],
  ['I paid Nora back the €250.', owes('paid Nora back the €250')],
];
const PAID_DE: Told[] = [
  ['Ich habe Nora ihr Geld zurückgegeben, erledigt.', owes('Nora ihr Geld zurückgegeben')],
  ['Nora und ich sind quitt.', owes('Nora und ich sind quitt')],
  ['Ich schulde Nora nichts mehr.', owes('schulde Nora nichts mehr')],
  ['Nora hat ihr Geld wieder.', owes('Nora hat ihr Geld wieder')],
];
const THEIRS: [Told, Told][] = [
  [LENT, ['Nora paid me back.', owes('paid me back', { subject: 'Nora' })]],
  [LENT, ['I got my money back from Nora.', owes('got my money back from Nora')]],
  [LENT, ['Nora and I are even.', owes('Nora and I are even')]],
  [LENT_DE, ['Nora hat mir das Geld zurückgegeben.', owes('Nora hat mir das Geld zurückgegeben')]],
  [LENT_DE, ['Nora hat mir alles zurückgezahlt.', owes('mir alles zurückgezahlt', { subject: 'Nora' })]],
];

test('debt.person: a debt that was paid back is over when the owner names only the person', async (t) => {
  const ways = [
    ...PAID.map((w) => [TICKETS, w] as const),
    ...PAID_DE.map((w) => [TICKETS_DE, w] as const),
    ...THEIRS,
  ];
  for (const [first, [text, found]] of ways) {
    const amount = textOf(first[1]?.['value']);
    const value =
      first === LENT || first === LENT_DE || first === TICKETS || first === TICKETS_DE
        ? first[0].replace(/\.$/, '')
        : amount;
    for (const named of [value, null]) {
      const s = await told(t, first, IDRIS);
      s.writer = () => [{ ...found, updates: named === null ? null : row(named) }];
      await s.say(s.chat(), text);
      const about = `${text} (${String(named)}): ${open(s).join(' | ')}`;
      assert.equal(has(open(s), amount), named !== value, about);
      assert.ok(has(open(s), '80 euros'), about);
      assert.equal(open(s).length, named === value ? 1 : 2, `${about}: paying is no debt`);
      // The reading did not say which: both stay, and one card asks.
      assert.equal(s.cards().length, named === value ? 0 : 1, about);
      if (named === value) assert.equal(s.facts(`value LIKE '%${amount}%'`).length, 1, 'it is history');
      else {
        const [card] = s.cards();
        const options = card?.body['options'] as string[];
        assert.ok(!options.some((x) => x.includes('80')), `${about}: nobody else is asked about`);
        await s.tap(card?.id ?? '', options[0] ?? '');
        assert.ok(!has(open(s), amount), about);
      }
    }
  }
});

test('debt.which: with two open debts to one person both stay, and one card asks which', async (t) => {
  for (const [first, second, [text, ...items]] of [
    [TICKETS, LUNCH, ["I gave Nora her money back, that's done.", owes('gave Nora her money back')]],
    [TICKETS, LUNCH, ['Nora and I are even.', owes('Nora and I are even'), owes('even')]],
    [TICKETS, LUNCH, ['I paid Nora back yesterday.', owes('', { stance: 'done', span: 'paid Nora back' })]],
    [TICKETS_DE, LUNCH_DE, ['Nora und ich sind quitt.', owes('Nora und ich sind quitt')]],
    [TICKETS_DE, LUNCH_DE, ['Ich habe Nora ihr Geld zurückgegeben.', owes('Nora ihr Geld zurückgegeben')]],
  ] as [Told, Told, Told][]) {
    const named = items.map((i) => ({ ...i, updates: row(first[0].replace(/\.$/, '')) }));
    const s = await told(t, first, second, IDRIS, [text, ...named]);
    assert.equal(open(s).length, 3, text);
    const [card, ...more] = s.cards();
    assert.ok(card !== undefined && more.length === 0, text);
    const options = card.body['options'] as string[];
    assert.equal(options.length, 4, options.join(' | '));
    assert.ok(!options.some((x) => x.includes('80')), 'nobody else is asked about');
    await s.tap(card.id, options.find((x) => x.includes('40')) ?? '');
    assert.deepEqual([has(open(s), '250'), has(open(s), '40')], [true, false], text);
  }
  const even: Told = ['Nora and I are even.', owes('Nora and I are even')];
  for (const [answer, left] of [
    ['All of them', 1],
    ['None of them', 3],
  ] as const) {
    const s = await told(t, TICKETS, LUNCH, IDRIS, even);
    await s.tap(s.cards()[0]?.id ?? '', answer);
    assert.equal(open(s).length, left, answer);
  }
  // The reason, the amount or who paid tells one from the other.
  for (const [second, text, stays] of [
    [LUNCH, 'I paid Nora back for the tickets', '40'],
    [LUNCH, 'I gave Nora the 250 euros back', '40'],
    [LENT, 'I gave Nora her money back', '60'],
  ] as const) {
    const s = await told(t, TICKETS, second, [text, owes(text, { updates: row(NORA) })]);
    assert.deepEqual([open(s).length, has(open(s), stays), s.cards().length], [1, true, 0], text);
  }
});

test('debt.care: another person, another thing, a plan or a part of it ends no debt', async (t) => {
  for (const [text, more] of [
    ['I gave Orla her money back.', {}],
    ['I paid Mika back.', {}],
    ['I gave Orla the money for the tickets back.', {}],
    ['Nora paid me back.', {}],
    ['I will give Nora her money back in May.', {}],
    ['I gave Nora half of her money back.', {}],
    ['I gave Nora 100 euros back.', {}],
    ['Nora gave me my book back.', { predicate: 'returned' }],
    ['The dinner with Nora is cancelled.', { predicate: 'dinner' }],
    ['Nora and I are even better friends now.', { predicate: 'relation' }],
    ['Nora is over the flu.', { predicate: 'condition' }],
    ['Ich habe Orla ihr Geld zurückgegeben.', {}],
    ['Ich habe Nora ihr Geld noch nicht zurückgegeben.', {}],
    ['Ich habe Noras Essen bezahlt.', { predicate: 'paid_for' }],
  ] as const) {
    const s = await told(t, TICKETS, [text, owes(text.replace(/\.$/, ''), { ...more, updates: row(NORA) })]);
    assert.ok(has(open(s), '250 euros'), `${text}: ${open(s).join(' | ')}`);
  }
  // It names a reason of its own, so it can be another debt: that is a question, and no loss.
  const s = await told(t, TICKETS, [
    'I paid Nora back for the taxi.',
    owes('paid Nora back for the taxi', { updates: row(NORA) }),
  ]);
  assert.deepEqual([open(s), s.cards().length], [[NORA], 1]);
  // Of a debt that nobody knew of there is no open one now.
  assert.deepEqual(
    open(await told(t, ['I gave Nora her money back.', owes('gave Nora her money back')])),
    [],
  );
});

// -- What was only considered

const maybe = (value: string, more: JsonObject = {}): JsonObject =>
  trip(value, { stance: 'guessed', ...more });
const IN_MAY: Told = ['In May maybe Porto.', maybe('Porto')];
const IN_MAY_DE: Told = ['Im Mai vielleicht nach Porto.', maybe('nach Porto')];

test('guess.decided: what the owner only considered gives way to what they decided', async (t) => {
  for (const [first, [text, found]] of [
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon')]],
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon in May')]],
    [IN_MAY, ["It's Lisbon in May, booked.", fact('decision', 'Lisbon in May', { kind: 'decision' })]],
    [IN_MAY, ['In May we are going to Lisbon.', trip('Lisbon')]],
    [IN_MAY, ["It's Porto in May, booked.", trip('Porto in May')]],
    [IN_MAY, ["It's Porto, booked.", trip('Porto')]],
    [IN_MAY_DE, ['Im Mai wird es Lissabon, gebucht.', trip('Lissabon')]],
    [IN_MAY_DE, ['Es wird Lissabon im Mai, ist gebucht.', trip('Lissabon im Mai')]],
    [
      ['Maybe Porto for our anniversary.', maybe('Porto')],
      ['For our anniversary we booked Lisbon.', trip('Lisbon')],
    ],
    [
      ['Vielleicht Porto für den Hochzeitstag.', maybe('Porto')],
      ['Für den Hochzeitstag ist jetzt Lissabon gebucht.', trip('Lissabon')],
    ],
  ] as [Told, [string, JsonObject]][]) {
    const considered = textOf(first[1]?.['value']);
    // Both in one chat, where the reading is shown what was just said.
    const s = captureLab(t);
    const chat = s.chat();
    s.writer = () => first.slice(1) as JsonObject[];
    await s.say(chat, first[0]);
    s.writer = () => [{ ...found, updates: row(considered) }];
    await s.say(chat, text);
    const about = `${first[0]} ${text}`;
    assert.deepEqual([open(s), s.cards().length], [[found['value']], 0], about);
    const [guess] = s.facts();
    assert.equal(
      guess?.supersededBy,
      s.facts('valid_to IS NULL')[0]?.id,
      `${about}: it stays in the history`,
    );
    assert.equal(s.facts('valid_to IS NULL')[0]?.unsure, false, about);
  }
});

test('guess.care: a guess gives way to nothing else, and takes no place itself', async (t) => {
  for (const [first, [text, found], named] of [
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon')], false],
    [IN_MAY, ["It's Lisbon in June, booked.", trip('Lisbon')], true],
    [IN_MAY_DE, ['Im Juni wird es Lissabon, gebucht.', trip('Lissabon')], true],
    [IN_MAY, ['In May my sister goes to Lisbon.', trip('Lisbon', { subject: 'my sister' })], true],
    [IN_MAY, ['In May I have the dentist, booked.', fact('appointment', 'the dentist')], true],
    [IN_MAY, ['I also go to Lisbon in May.', trip('Lisbon')], true],
    [IN_MAY, ['Or perhaps Faro in May.', maybe('Faro')], true],
    [["It's Lisbon in May, booked.", trip('Lisbon')], ['In May maybe Porto.', maybe('Porto')], true],
    [
      ['Im Mai wird es Lissabon.', trip('Lissabon')],
      ['Im Mai vielleicht nach Porto.', maybe('nach Porto')],
      true,
    ],
    // One decision takes the place of another only with a word of change.
    [["It's Lisbon in May, booked.", trip('Lisbon')], ['Porto in May is booked.', trip('Porto')], true],
    [['Im Mai wird es Lissabon.', trip('Lissabon')], ['Porto im Mai ist gebucht.', trip('Porto')], true],
  ] as [Told, [string, JsonObject], boolean][]) {
    const s = captureLab(t);
    const chat = s.chat();
    const known = textOf(first[1]?.['value']);
    s.writer = () => first.slice(1) as JsonObject[];
    await s.say(chat, first[0]);
    s.writer = () => [{ ...found, updates: named ? row(known) : null }];
    await s.say(chat, text);
    assert.deepEqual([open(s), s.cards().length], [[known, found['value']], 0], `${first[0]} ${text}`);
  }
});

// -- N11: what is told to one bot alone stands in no row that others see

test('aside.nowhere: words for one bot alone stand in no text that another bot can be shown', async (t) => {
  const aside = 'Idris will be let go';
  const van = (more: JsonObject = {}): JsonObject =>
    fact('decision', '800 euros', { kind: 'decision', ...more });
  const idris = fact('leaves', 'let go', { subject: 'Idris', who: 'only_you' });
  for (const text of [
    `We also decided on 800 euros for the van, and just between us ${aside}`,
    `We also decided on 800 euros for the van, just between us, ${aside}`,
    `Just between us ${aside}, and we decided on 800 euros for the van`,
    `We decided on 800 euros for the van because ${aside}, that is only for you`,
    `Wir haben 800 euros für den Van beschlossen, und unter uns: ${aside}`,
  ])
    for (const found of [
      [van()],
      [van(), idris],
      [van({ value: text }), idris],
      [van({ reason: aside }), idris],
    ]) {
      const s = await told(
        t,
        [
          'We decided on 5000 euros for the booth',
          fact('decision/booth', '5000 euros', { kind: 'decision' }),
        ],
        [text, ...found],
      );
      const shared = s.facts().filter((f) => f.knownTo === null);
      const texts = JSON.stringify(shared.map((f) => [f.subject, f.predicate, f.value, f.reason]));
      assert.ok(!/idris|let go/i.test(texts), `${text}: ${texts}`);
      const stored = s.store.readTx((r) =>
        r
          .prepare(
            'SELECT x.head, x.text FROM recall_fts x JOIN facts f ON f.n * 2 = x.rowid WHERE f.known_to IS NULL',
          )
          .all(),
      );
      assert.ok(!/idris|let go/i.test(JSON.stringify(stored)), text);
    }
});

test('aside.languages: the words alone are enough to keep a thing with one bot', async (t) => {
  for (const text of [
    'Unter uns gesagt, ich verlasse die Firma',
    'Unter uns: ich verlasse die Firma',
    'Nur für dich: ich verlasse die Firma',
    'Sag das keinem, aber ich verlasse die Firma',
    'Ich verlasse die Firma. Sag das niemandem.',
    'Ich verlasse die Firma, das bleibt unter uns',
    "Don't tell anyone, but ich verlasse die Firma",
    'Entre nous, ich verlasse die Firma',
    'Entre nosotros, ich verlasse die Firma',
  ]) {
    const s = await told(t, [text, fact('plans', 'verlasse die Firma')]);
    assert.deepEqual(s.facts()[0]?.knownTo, ['one'], text);
  }
});

// -- N14: a time belongs to its own clause

test('times.after: "until" holds for the clause in which it stands', async (t) => {
  for (const [text, predicate, value] of [
    ['Moved to Lisbon after I lived in Porto until March 2026', 'lives_in', 'Lisbon'],
    ['I was at Numbat until May 2026 then Fennel took me on', 'employer', 'Fennel'],
    ['I lived in Porto until March 2026 before I moved to Lisbon', 'lives_in', 'Lisbon'],
    ['Ich bin nach Lissabon gezogen, nachdem ich until March 2026 in Porto war', 'lives_in', 'Lissabon'],
  ] as const) {
    const s = await told(t, [text, fact(predicate, value)]);
    assert.deepEqual([s.facts()[0]?.value, s.facts()[0]?.validTo], [value, null], text);
  }
});

test('ending.guard: the database refuses what the code would not do, and a refused ending loses no words', (t) => {
  const s = captureLab(t);
  const keep = (subject: string, predicate: string, value: string, more: object = {}): string =>
    s.keep({ subject, predicate, value, origin: 'owner', ...more }).id;
  const [idris, mika] = [keep('Idris', 'size/shoe', '44'), keep('Mika', 'size/shoe', '40')];
  assert.throws(
    () =>
      s.store.tx((tx) =>
        tx.prepare('UPDATE facts SET valid_to = 1, superseded_by = ? WHERE id = ?').run([mika, idris]),
      ),
    /only the owner replaces/,
  );
  // Named all the same, it is written beside.
  keep('Mika', 'size/hat', '58', { instead: idris });
  keep('Idris', 'drives', 'a Volvo', { instead: idris });
  keep('Idris', 'size/shoe', '45');
  assert.deepEqual(open(s), ['44', '40', '58', 'a Volvo', '45']);
  keep('IDRIS', 'size/shoe', '46', { instead: idris });
  assert.ok(!open(s).includes('44'));
});
