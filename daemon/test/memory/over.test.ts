import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type CaptureLab, captureLab, forget, item, row } from '../support/capture-lab.ts';

const says =
  (...items: JsonObject[]) =>
  (): JsonObject[] =>
    items;
const debt = (value: string, more: JsonObject = {}): JsonObject =>
  item({ predicate: 'debt', value, sensitive: true, ...more });
/** What is still open or in force, without what is said to be over. */
const open = (s: CaptureLab): string[] =>
  s.facts('valid_to IS NULL').flatMap((f) => (f.value === '(none)' || f.open === false ? [] : [f.value]));

/** Two debts and a promise, and then what is said of them. */
async function owing(t: TestContext): Promise<{ s: CaptureLab; chat: string; ids: Record<string, string> }> {
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = says(
    debt('€300', { predicate: 'debt/idris' }),
    debt('€80', { predicate: 'debt/mika' }),
    item({ kind: 'promise', predicate: 'offsite', value: 'organise the offsite' }),
    item({ predicate: 'appointment/dentist', value: 'on 2031-05-04' }),
  );
  await s.say(
    chat,
    'I owe Idris €300 and I owe Mika €80. I will organise the offsite. My dentist appointment is on 2031-05-04.',
  );
  const ids = Object.fromEntries(s.facts().map((f) => [f.value, f.id]));
  assert.equal(open(s).length, 4);
  return { s, chat, ids };
}

test('over.settled: what the owner calls paid back, settled or cancelled is over when the reading names it', async (t) => {
  /** What becomes of the row: it ends, a card asks, or it stays beside what was said. */
  type Then = 'ends' | 'asks' | 'stays';
  type Reading = [Then, (ids: Record<string, string>) => JsonObject];
  const cases: [string, string, Reading[]][] = [
    [
      'I paid Idris back the €300',
      '€300',
      [
        [
          'ends',
          (ids) =>
            debt('', { stance: 'done', updates: ids['€300'] ?? '', span: 'I paid Idris back the €300' }),
        ],
        ['asks', () => debt('', { stance: 'done', span: 'I paid Idris back the €300' })],
        ['asks', () => debt('€300', { stance: 'past', span: 'I paid Idris back the €300' })],
        ['asks', () => debt('paid', { predicate: 'debt/idris', span: 'I paid Idris back' })],
        ['asks', () => item({ subject: 'Idris', predicate: 'repaid', value: '€300' })],
      ],
    ],
    [
      'My debt with Mika is settled',
      '€80',
      [
        ['asks', () => debt('settled', { predicate: 'debt/mika' })],
        ['asks', () => debt('settled')],
        ['ends', (ids) => debt('settled', { updates: ids['€80'] ?? '' })],
        // The reading names the wrong one; the sentence names Mika.
        [
          'asks',
          (ids) =>
            debt('', { stance: 'done', updates: ids['€300'] ?? '', span: 'My debt with Mika is settled' }),
        ],
      ],
    ],
    [
      'The offsite is cancelled',
      'organise the offsite',
      [
        ['stays', () => item({ predicate: 'offsite', value: 'cancelled' })],
        [
          'ends',
          (ids) =>
            item({
              ...{ value: '', stance: 'done', span: 'The offsite' },
              updates: ids['organise the offsite'] ?? '',
            }),
        ],
      ],
    ],
    [
      'The dentist appointment was cancelled',
      'on 2031-05-04',
      [
        ['stays', () => item({ predicate: 'appointment/dentist', value: 'cancelled' })],
        [
          'ends',
          (ids) =>
            item({ value: '', stance: 'denied', updates: ids['on 2031-05-04'] ?? '', span: 'cancelled' }),
        ],
      ],
    ],
    [
      'Ich habe Mika die €80 zurückgezahlt',
      '€80',
      [
        ['asks', () => debt('€80', { predicate: 'debt/mika' })],
        ['ends', (ids) => debt('€80', { predicate: 'debt/mika', updates: ids['€80'] ?? '' })],
      ],
    ],
  ];
  for (const [text, over, readings] of cases)
    for (const [n, [then, reading]] of readings.entries()) {
      const { s, chat, ids } = await owing(t);
      const before = open(s);
      s.writer = says(reading(ids));
      await s.say(chat, text);
      const about = `${text} (${n}): ${open(s).join(' | ')}`;
      assert.equal(s.cards().length, then === 'asks' ? 1 : 0, about);
      const [card] = s.cards();
      if (card !== undefined) {
        assert.deepEqual(open(s), before, `${about}: until the owner says which`);
        const options = card.body['options'] as string[];
        assert.equal(options.length, 2, options.join(' | '));
        await s.tap(card.id, options[0] ?? '');
      }
      const left = open(s);
      const gone = before.filter((v) => !left.includes(v));
      assert.deepEqual(gone, then === 'stays' ? [] : [over], about);
      if (then !== 'stays') assert.ok(!left.some((v) => /settled|paid|cancelled/.test(v)), about);
      // It is history, and not gone.
      assert.ok(s.facts(`id = '${ids[over] ?? ''}'`).length === 1, about);
    }
});

test('over.care: what is only planned, partly paid, or said of something else ends nothing', async (t) => {
  for (const [text, reading] of [
    ['I will pay Idris back the €300 in May', debt('€300', { predicate: 'debt/idris' })],
    ['I have not paid Idris back the €300', debt('€300', { predicate: 'debt/idris' })],
    ['Is my debt with Mika settled?', debt('settled', { predicate: 'debt/mika', stance: 'asked' })],
    ['I paid Orla back the €20', debt('€20', { stance: 'past', predicate: 'debt/orla' })],
    [
      'We settled on blue for the logo',
      item({ kind: 'decision', predicate: 'decision/logo', value: 'blue' }),
    ],
    ['I returned to Porto yesterday', item({ predicate: 'returned', value: 'to Porto' })],
  ] as const) {
    const { s, chat, ids } = await owing(t);
    s.writer = says(reading);
    await s.say(chat, text);
    const left = open(s);
    assert.ok(
      Object.keys(ids).every((v) => left.includes(v)),
      `${text}: ${left.join(' | ')}`,
    );
  }
  const { s, chat } = await owing(t);
  s.writer = says(debt('€100', { predicate: 'debt/idris', stance: 'past' }));
  await s.say(chat, 'I paid Idris back €100 of it');
  assert.ok(open(s).includes('€300'), 'a part of it is not all of it');
});

test('over.no_longer: a medicine or an allergy ends when the reading and the words name it, and is asked about when only the words do', async (t) => {
  const med = (name: string, value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: `medication/${name}`, value, sensitive: true, ...more });
  const allergy = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'allergic_to', value, sensitive: true, ...more });
  for (const [text, found, right, wrong] of [
    ['I no longer take metformin', med('metformin', ''), '500 mg', '5 mg'],
    ['I stopped the metformin', med('metformin', ''), '500 mg', '5 mg'],
    ['Ich nehme kein Metformin mehr', med('metformin', ''), '500 mg', '5 mg'],
    ['I am no longer allergic to nuts', allergy(''), 'nuts', 'eggs'],
    ['I no longer take orlistat', med('orlistat', ''), null, '5 mg'],
  ] as const)
    for (const named of [right, wrong, null]) {
      const s = captureLab(t);
      const chat = s.chat();
      s.writer = says(med('ramipril', '5 mg'), med('metformin', '500 mg'), allergy('nuts'), allergy('eggs'));
      await s.say(chat, 'I take ramipril, 5 mg, and metformin, 500 mg. I am allergic to nuts and to eggs.');
      const all = ['5 mg', '500 mg', 'nuts', 'eggs'];
      assert.deepEqual(open(s), all);
      const updates = named === null ? null : row(named);
      s.writer = says({ ...found, stance: 'denied', span: text, updates });
      await s.say(chat, text);
      const about = `${text} (${String(named)})`;
      const isEnded = right !== null && named === right;
      assert.deepEqual(
        open(s),
        all.filter((v) => !isEnded || v !== right),
        about,
      );
      // Nothing is known of the last one.
      assert.equal(s.cards().length, isEnded || right === null ? 0 : 1, about);
      const [card] = s.cards();
      if (card === undefined || right === null) continue;
      const options = card.body['options'] as string[];
      assert.deepEqual([options.length, options[0]?.includes(right)], [2, true], options.join(' | '));
      await s.tap(card.id, options[0] ?? '');
      assert.ok(!open(s).includes(right), about);
    }
});

test('over.other_trip: a trip that is off is the one that the words name, and "the trip" when they name none', async (t) => {
  for (const [text, named, left] of [
    ['My trip to Lisbon is cancelled', 'Lisbon', ['Porto']],
    ['My trip to Lisbon is cancelled', 'Porto', ['Lisbon', 'Porto']],
    ['The trip is off', 'Lisbon', ['Porto']],
  ] as const) {
    const s = captureLab(t);
    const chat = s.chat();
    const trip = (value: string, more: JsonObject = {}): JsonObject =>
      item({ predicate: 'trip', value, ...more });
    s.writer = says(trip('Lisbon'), trip('Porto'));
    await s.say(chat, 'I am going to Lisbon in May and to Porto in June');
    s.writer = says(trip('', { stance: 'done', span: text, updates: row(named) }));
    await s.say(chat, text);
    assert.deepEqual(open(s), left, `${text} (${named})`);
  }
});

test('forget.asks: a request to forget that the words do not confirm brings a card, and never silence', async (t) => {
  for (const [text, span] of [
    ['Take that about Idris out of your notes', 'Take that about Idris out of your notes'],
    ['No forget that', 'forget that'],
    ['I do not want you to know about Idris', 'about Idris'],
    ['Idris is none of your business', 'something that was not said'],
  ] as const)
    for (const named of [true, false]) {
      const s = captureLab(t);
      const chat = s.chat();
      s.writer = says(item({ subject: 'Idris', predicate: 'allergic_to', value: 'nuts', sensitive: true }));
      await s.say(chat, 'Idris is allergic to nuts');
      // A long time later, when it is neither what was just said nor what was just shown.
      const later = text.startsWith('No') ? chat : s.chat();
      s.writer = says(forget(span, named ? (s.facts()[0]?.id ?? '') : null));
      await s.say(later, text);
      const about = `${text} ${String(named)}`;
      assert.deepEqual([s.forgotten, s.cards().length], [[], 1], about);
      const [card] = s.cards();
      assert.deepEqual(card?.body['options'], ['Idris: allergic to, nuts', 'None of them'], about);
      await s.tap(card.id, 'Idris: allergic to, nuts');
      assert.deepEqual(s.forgotten, [[s.facts()[0]?.id]], about);
    }
  // Of what this bot may not know, the card says only that there is something.
  const s = captureLab(t);
  s.writer = says(item({ subject: 'Idris', predicate: 'allergic_to', value: 'nuts', sensitive: true }));
  await s.say(s.chat({ bot: 'one' }), 'Idris is allergic to nuts');
  s.writer = says(forget('Take that about Idris out of your notes'));
  await s.say(s.chat({ bot: 'two' }), 'Take that about Idris out of your notes');
  assert.ok(!JSON.stringify(s.cards()).includes('nuts'));
});
