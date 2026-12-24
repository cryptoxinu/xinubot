import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type CaptureLab, captureLab, forget, item } from '../support/capture-lab.ts';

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

test('over.settled: what the owner calls paid back, settled or cancelled is over, however it is read', async (t) => {
  type Reading = (ids: Record<string, string>) => JsonObject;
  const cases: [string, string, Reading[]][] = [
    [
      'I paid Idris back the €300',
      '€300',
      [
        (ids) => debt('', { stance: 'done', updates: ids['€300'] ?? '', span: 'I paid Idris back the €300' }),
        () => debt('', { stance: 'done', span: 'I paid Idris back the €300' }),
        () => debt('€300', { stance: 'past', span: 'I paid Idris back the €300' }),
        () => debt('paid', { predicate: 'debt/idris', span: 'I paid Idris back' }),
        () => item({ subject: 'Idris', predicate: 'repaid', value: '€300' }),
      ],
    ],
    [
      'My debt with Mika is settled',
      '€80',
      [
        () => debt('settled', { predicate: 'debt/mika' }),
        () => debt('settled'),
        (ids) => debt('settled', { updates: ids['€80'] ?? '' }),
        // The reading names the wrong one; the sentence names Mika.
        (ids) =>
          debt('', { stance: 'done', updates: ids['€300'] ?? '', span: 'My debt with Mika is settled' }),
      ],
    ],
    [
      'The offsite is cancelled',
      'organise the offsite',
      [
        () => item({ predicate: 'offsite', value: 'cancelled' }),
        (ids) =>
          item({
            value: '',
            stance: 'done',
            updates: ids['organise the offsite'] ?? '',
            span: 'The offsite',
          }),
      ],
    ],
    [
      'The dentist appointment was cancelled',
      'on 2031-05-04',
      [
        () => item({ predicate: 'appointment/dentist', value: 'cancelled' }),
        (ids) =>
          item({ value: '', stance: 'denied', updates: ids['on 2031-05-04'] ?? '', span: 'cancelled' }),
      ],
    ],
    ['Ich habe Mika die €80 zurückgezahlt', '€80', [() => debt('€80', { predicate: 'debt/mika' })]],
  ];
  for (const [text, over, readings] of cases)
    for (const [n, reading] of readings.entries()) {
      const { s, chat, ids } = await owing(t);
      const before = open(s);
      s.writer = says(reading(ids));
      await s.say(chat, text);
      const about = `${text} (${n})`;
      const left = open(s);
      assert.deepEqual(
        before.filter((v) => !left.includes(v)),
        [over],
        `${about}: ${left.join(' | ')}`,
      );
      assert.ok(!left.some((v) => /settled|paid|cancelled/.test(v)), about);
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

test('over.no_longer: a thing that is no longer so is the one that the words name', async (t) => {
  const s = captureLab(t);
  const chat = s.chat();
  const med = (name: string, value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: `medication/${name}`, value, sensitive: true, ...more });
  s.writer = says(med('ramipril', '5 mg'), med('metformin', '500 mg'));
  await s.say(chat, 'I take ramipril, 5 mg, and metformin, 500 mg');
  const [ramipril] = s.facts();
  s.writer = says(
    med('metformin', '', { stance: 'denied', updates: ramipril?.id ?? '', span: 'no longer take metformin' }),
  );
  await s.say(chat, 'I no longer take metformin');
  assert.deepEqual(open(s), ['5 mg']);
  s.writer = says(med('orlistat', '', { stance: 'denied', updates: ramipril?.id ?? '', span: 'no longer' }));
  await s.say(chat, 'I no longer take orlistat');
  assert.deepEqual(open(s), ['5 mg'], 'nothing is known of that one');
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
