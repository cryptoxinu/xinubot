import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { eur } from '../trackers/support/lab.ts';
import { type CaptureLab, RUNS, captureLab } from './support/lab.ts';

/** Both languages, as a model would write the patterns of somebody who runs. */
const RUNS_IN_TWO = RUNS.replace(
  /capture:[^]*$/,
  `capture:
  - { words: ['ran|jogged', '{distance}'], slots: [{ field: distance, type: number, unit: km }] }
  - { words: ['bin', '{distance}', 'gelaufen'], slots: [{ field: distance, type: number, unit: km }] }
`,
);
async function withRuns(t: TestContext): Promise<CaptureLab> {
  const x = await captureLab(t);
  x.tracker('runs', RUNS_IN_TWO);
  return x;
}
const written = (x: CaptureLab): number => x.count('SELECT count(*) AS n FROM record_history');

/** What has happened, is the owner's own and is wholly understood: a row by code. */
const ENTRIES: readonly (readonly [string, number, string?])[] = [
  ['Ran 8 km yesterday.', 8],
  ['Jogged 4 km this morning.', 4],
  ['Paid Maria 35 euros.', -3_500, 'Maria'],
  ['Bezahlt 18 Euro für Parken.', -1_800, 'Parken'],
  ['Gestern bezahlt 40 Euro für Benzin.', -4_000, 'Benzin'],
  ['Gekauft Schuhe für 60 Euro.', -6_000, 'Schuhe'],
];
/** Whatever is denied, lies ahead, asks, is somebody else's or was said by somebody else: a model hears it. */
const NONE: readonly string[] = [
  ...["I didn't run 8 km.", 'Never paid Maria 35 euros.', "I haven't bought shoes for 60 euros."],
  'Ich bin keine 8 km gelaufen.',
  'Nicht bezahlt 18 Euro für Parken.',
  'Ich habe keine Schuhe für 60 Euro gekauft.',
  ...['I might run 8 km tomorrow.', 'How far did I jog yesterday?', 'Remind me tomorrow to pay Maria.'],
  ...['Morgen laufe ich 8 km.', 'Wie viel habe ich gestern bezahlt?', 'Erinnere mich morgen an die Miete.'],
  ...['Anna ran 8 km.', "Anna's account has 700 euros.", '“Ran 8 km”'],
  ...['Anna ist 8 km gelaufen.', 'Annas Konto hat 700 Euro.', '„Bezahlt 18 Euro für Parken“'],
  'I was paid 75 euros for tutoring.',
];
/** Forms of the same that no list of sentences has named. */
const MORE_NONE: readonly string[] = [
  ...['"Ran 8 km"', '‘Ran 8 km’', '«Ran 8 km»', "'Paid Maria 35 euros'", '„Ran 8 km‟.'],
  ...['Paid by Anna 20 euros', 'Got paid 75 euros for tutoring', 'Paid back Maria 35 euros'],
  ...['Bezahlt hat Anna 20 Euro', '75 Euro für Nachhilfe bezahlt bekommen', 'Bezahlt von Anna 20 Euro'],
  ...['The kids’ account has 700 euros', "My sister's account has 700 euros", 'Mamas Konto hat 700 Euro'],
];

test('capture.sentences: what is complete is a row by code, in both languages', async (t) => {
  const x = await withRuns(t);
  for (const [text, value, name] of ENTRIES) {
    const before = written(x);
    assert.equal(await x.hears(x.chat(), text), 0, text);
    assert.equal(written(x) - before, 1, text);
    if (name === undefined) assert.equal(x.records('runs').at(-1)?.data['distance'], value, text);
    else {
      const { amount, text: what } = x.records('money-transactions').at(-1)?.data ?? {};
      assert.deepEqual([amount, what], [eur(value) as Json, name], text);
    }
  }
});

test('capture.sentences: of whatever is not proven completely code writes nothing, and a model is asked', async (t) => {
  const x = await withRuns(t);
  for (const text of [...NONE, ...MORE_NONE]) {
    const [rows, from] = [written(x), x.requests()];
    await x.tell(x.chat(), text);
    assert.deepEqual([text, written(x) - rows, x.requests() - from], [text, 0, 1]);
  }
});

test('capture.sentences: a correction is the owner’s own word on the entry above, and a quotation is none', async (t) => {
  const x = await withRuns(t);
  for (const [text, distance] of [
    ['Actually, 7 km.', 7],
    ['Nein, 7 km.', 7],
    ['7 statt 8.', 7],
    ['“No, 7”', 8],
    ['„Nein, 7“', 8],
    ['"7 not 8"', 8],
  ] as const) {
    const thread = x.chat();
    assert.equal(await x.hears(thread, 'Ran 8 km'), 0);
    const from = x.requests();
    await x.tell(thread, text);
    assert.equal(x.requests() - from, distance === 8 ? 1 : 0, text);
    assert.equal(x.records('runs').at(-1)?.data['distance'], distance, text);
    x.script.drop();
  }
});

test('capture.sentences: the balance of an account is read by code once the owner has such an account', async (t) => {
  const x = await withRuns(t);
  const thread = x.chat();
  const from = x.requests();
  const [first] = await x.does(thread, 'Savings account has 700 euros', [
    'tracker',
    {
      op: 'upsert',
      collection: 'money-accounts',
      key: { name: 'Savings' },
      values: { balance: eur(70_000) },
    },
  ]);
  assert.equal(first?.isError, false, first?.text);
  assert.ok(x.requests() > from, 'whose account it is only a model can tell');
  assert.equal(await x.hears(thread, 'Savings account has 800 euros'), 0);
  assert.deepEqual(
    x.records('money-accounts').map((r) => [r.data['name'], r.data['balance']]),
    [['Savings', eur(80_000)]],
  );
});
