import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { samePayments, togetherAs } from '../../src/money/views/same.ts';
import { findCollection } from '../../src/trackers/rows.ts';
import { type Values, textOf } from '../../src/trackers/types.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { eur } from '../trackers/support/lab.ts';
import { type MoneyLab, moneyLab, pay, upsert } from './support.ts';

const PAYMENTS = 'money-transactions';
interface BankLine {
  ref: string;
  text: string;
  minor: number;
  date?: string;
}
/** Lines out of a file of the bank, as code copies them. */
function bank(x: MoneyLab, ...lines: BankLine[]): void {
  x.tx((tx) => {
    for (const { ref, text, minor, date = x.today() } of lines)
      x.port('trackers').sheet.write(tx, {
        ...{ space: 'work', collection: PAYMENTS, key: { account: 'Current 7', ref } },
        values: { text, date, amount: eur(minor) },
        labels: { ...NO_LABELS, untrusted: true, private: true, spaces: ['work'] },
        evidence: [{ kind: 'file', ref: `f1:${ref}`, digest: 'f1', observedAt: x.clock.now() }],
      });
  });
}
const coffee = (x: MoneyLab): Promise<string> =>
  x.tries('Paid 3.50 euros for coffee', pay({ amount: eur(-350), text: 'coffee' }));
const lunch = (x: MoneyLab): Promise<string> =>
  x.tries('Paid 24.50 euros at Wren Cafe', pay({ amount: eur(-2_450), text: 'Wren Cafe' }));
/** Each payment by its text, with what is known of it at the bank. */
const payments = (x: MoneyLab): unknown[] =>
  x
    .held(PAYMENTS)
    .map((r) => [r['text'], r['bank_ref'] ?? null, r['maybe_same_as'] ?? null, r['other_than'] ?? null])
    .sort();
const options = (x: MoneyLab): string[] => (x.openCards('question')[0]?.body['options'] ?? []) as string[];
function answers(x: MoneyLab, option: string): void {
  const [card = assert.fail('nothing is asked')] = x.openCards('question');
  x.tx((tx) => {
    const body = { ...card.body, answer: option } as never;
    tx.updateCard(card.id, { state: 'resolved', resolvedBy: DEVICE, body });
  });
}

test('pairs.meant: the same amount, a few days and a word of the place make one payment, and nothing less is sure', () => {
  const said = (more: Values = {}): { data: Values } => ({
    data: {
      ...{ ref: 'said-0123456789abcdef', date: '2024-04-05', amount: eur(-350), text: 'Wren Cafe' },
      ...more,
    },
  });
  const line = (more: Values = {}): { data: Values } => ({
    data: {
      ...{ account: 'Current 7', ref: 'A-1', date: '2024-04-06', amount: eur(-350) },
      ...{ text: 'WREN CAFE 0123', ...more },
    },
  });
  const cases: [string, Values, Values[], 'sure' | 'open' | 'none'][] = [
    ['the place is named', {}, [{}], 'sure'],
    ['booked five days later', {}, [{ date: '2024-04-10' }], 'sure'],
    ['booked a week later', {}, [{ date: '2024-04-12' }], 'none'],
    ['booked long before', {}, [{ date: '2024-04-03' }], 'none'],
    ['another amount', {}, [{ amount: eur(-351) }], 'none'],
    ['got and not paid', {}, [{ amount: eur(350) }], 'none'],
    ['another currency', {}, [{ amount: { minor: -350, currency: 'GBP' } }], 'open'],
    ['another account', { account: 'Savings' }, [{}], 'none'],
    ['the same account', { account: 'current 7' }, [{}], 'sure'],
    ['another place', {}, [{ text: 'OTTER BOOKS' }], 'open'],
    ['only a word that every payment has', { text: 'card payment' }, [{ text: 'CARD PAYMENT 12' }], 'open'],
    ['two that name the place', {}, [{}, { ref: 'A-2' }], 'open'],
    ['one of two names it', {}, [{}, { ref: 'A-2', text: 'OTTER BOOKS' }], 'sure'],
    ['the owner said that it is another', { other_than: 'A-1' }, [{}], 'none'],
  ];
  for (const [what, own, lines, is] of cases) {
    const { sure, open } = samePayments([said(own)], lines.map(line));
    assert.equal(sure.length > 0 ? 'sure' : open.length > 0 ? 'open' : 'none', is, what);
  }
  const twice = samePayments([said(), said({ ref: 'said-0123456789abcdee' })], [line()]);
  assert.deepEqual([twice.sure.length, twice.open.length], [0, 2], 'two were said, and the bank has one');
});

test('pairs.joined: one sure match is one row with both sources, and Undo makes two of it for good', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await lunch(x), 'ok');
  const [said = assert.fail()] = x.records(PAYMENTS);
  bank(
    x,
    { ref: 'A-1', text: 'WREN CAFE 0123', minor: -2_450 },
    { ref: 'A-2', text: 'Rent', minor: -90_000 },
  );
  assert.deepEqual(payments(x), [
    ['Rent', null, null, null],
    ['Wren Cafe', 'A-1', null, null],
  ]);
  assert.deepEqual(x.row(said.id).data, {
    ...said.data,
    ...{ account: 'Current 7', bank_ref: 'A-1', bank_text: 'WREN CAFE 0123', bank_date: x.today() },
  });
  const from = x.revisions(said.id).flatMap((r) => r.evidence.map((e) => e.kind));
  assert.ok(from.includes('owner') && from.includes('file'), 'both places stay');
  assert.deepEqual(x.openCards('question'), []);

  await x.tapNotice('tracker_filled');
  const apart = [
    ['Rent', null, null, null],
    ['WREN CAFE 0123', null, null, null],
    ['Wren Cafe', null, null, 'A-1'],
  ];
  assert.deepEqual(payments(x), apart);
  bank(x, { ref: 'A-3', text: 'Books', minor: -1_200 });
  await x.crash();
  assert.deepEqual(payments(x).slice(1), apart, 'it is not joined again');
});

test('pairs.after: what the owner says after the file came is no second row either', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await x.tries('Paid 1 euro for gum', pay({ amount: eur(-100), text: 'gum' })), 'ok');
  bank(x, { ref: 'A-1', text: 'WREN CAFE 0123', minor: -2_450, date: x.today(1) });
  assert.equal(await lunch(x), 'ok');
  assert.deepEqual(payments(x), [
    ['Wren Cafe', 'A-1', null, null],
    ['gum', null, null, null],
  ]);
});

test('pairs.asked: a doubtful one is asked with its lines, has a mark until then, and is joined by the answer alone', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await coffee(x), 'ok');
  bank(x, { ref: 'A-1', text: 'Wren Cafe', minor: -350 }, { ref: 'A-2', text: 'Otter Books', minor: -350 });
  const open = [
    ['Otter Books', null, null, null],
    ['Wren Cafe', null, null, null],
    ['coffee', null, 'A-1\nA-2', null],
  ];
  assert.deepEqual(payments(x), open);
  const today = x.today();
  assert.deepEqual(options(x), [`Wren Cafe, ${today}`, `Otter Books, ${today}`, 'None of them']);
  const [card = assert.fail()] = x.openCards('question');
  assert.match(
    textOf(card.body['prompt']),
    /^You told me of coffee, -3\.50 EUR, on .*Which line of your bank/,
  );
  // Whoever adds up sees which row may count for the second time.
  const [seen] = await x.does(x.talk, 'What did I pay?', ['tracker', { op: 'query', collection: PAYMENTS }]);
  const marked = (seen?.value.records ?? []).filter((r) => r['twice'] !== undefined);
  assert.deepEqual(
    marked.map((r) => r.data['text']),
    ['coffee'],
  );
  assert.match(textOf(marked[0]?.['twice']), /leave this row out of a sum/);

  // Nobody is asked twice, whatever else comes in, nor after a crash.
  bank(x, { ref: 'A-3', text: 'Rent', minor: -90_000 });
  await x.crash();
  assert.deepEqual(
    x.openCards('question').map((c) => c.id),
    [card.id],
  );
  answers(x, `Otter Books, ${today}`);
  assert.deepEqual(payments(x), [
    ['Rent', null, null, null],
    ['Wren Cafe', null, null, null],
    ['coffee', 'A-2', null, null],
  ]);
  assert.deepEqual(x.openCards('question'), []);
});

test('pairs.none: when it is none of them both rows stay and count, and nobody asks again', async (t) => {
  const x = await moneyLab(t);
  await coffee(x);
  bank(x, { ref: 'A-1', text: 'Otter Books', minor: -350 });
  answers(x, 'None of them');
  const apart = [
    ['Otter Books', null, null, null],
    ['coffee', null, null, 'A-1'],
  ];
  assert.deepEqual(payments(x), apart);
  bank(x, { ref: 'A-1', text: 'Otter Books', minor: -350 }, { ref: 'A-2', text: 'Rent', minor: -90_000 });
  assert.deepEqual(x.openCards('question'), []);
  // One more line of that amount is a new question, about that line alone.
  bank(x, { ref: 'A-3', text: 'Wren Cafe', minor: -350 });
  assert.deepEqual(options(x), [`Wren Cafe, ${x.today()}`, 'None of them']);
});

test('pairs.crash: cut off between the file and the match, the next start finishes it', async (t) => {
  const x = await moneyLab(t);
  await lunch(x);
  let rows = 0;
  // The first row is that of the file. The next one would be the joined one.
  watchFaults((p) => {
    if (p === 'tracker_after_row' && ++rows > 1) throw new Error('cut');
  });
  try {
    bank(x, { ref: 'A-1', text: 'WREN CAFE 0123', minor: -2_450 });
  } finally {
    watchFaults(null);
  }
  assert.equal(rows, 2, 'it was cut off');
  assert.deepEqual(payments(x), [
    ['WREN CAFE 0123', null, null, null],
    ['Wren Cafe', null, null, null],
  ]);
  await x.crash();
  assert.deepEqual(payments(x), [['Wren Cafe', 'A-1', null, null]]);
});

test('pairs.code: what code finds out is written by no bot, and lots come only out of a file', async (t) => {
  const x = await moneyLab(t);
  await lunch(x);
  const ref = textOf(x.held(PAYMENTS)[0]?.['ref']);
  const before = payments(x);
  for (const values of [{ bank_ref: 'A-1' }, { maybe_same_as: 'A-1' }, { other_than: 'A-1' }] as JsonObject[])
    assert.match(await x.tries('That was A-1', pay(values, { ref })), /is written by code/);
  assert.match(
    await x.tries(
      'Savings: day first',
      upsert('money-accounts', { name: 'Savings' }, { dates: 'day_first' }),
    ),
    /dates is written by code/,
  );
  assert.match(
    await x.tries(
      'I hold 10 Otter',
      upsert('holding-lots', { instrument: 'Otter', lot: 'one' }, { quantity: 10 }),
    ),
    /lots come with a file/,
  );
  assert.deepEqual(payments(x), before);
});

/** The owner deletes the last message of theirs. */
async function deletes(x: MoneyLab): Promise<void> {
  const message = x.store.readTx((r) =>
    String(r.prepare("SELECT id FROM messages WHERE role = 'owner' ORDER BY id DESC").get()?.['id']),
  );
  const p = x.port('purger');
  const g = await p.gather([message]);
  await p.written(x.tx((tx) => p.begin(tx, g, false)));
  await p.idle();
}
test('pairs.purge: what the owner said goes with the question or the notice about it, and the line of the bank stays', async (t) => {
  const x = await moneyLab(t);
  await coffee(x);
  bank(x, { ref: 'A-1', text: 'Otter Books', minor: -350 });
  assert.equal(x.openCards('question').length, 1);
  await deletes(x);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body LIKE '%coffee%'"), 0);
  const books = ['Otter Books', null, null, null];
  assert.deepEqual(payments(x), [books]);
  assert.equal(x.count("SELECT count(*) FROM meta WHERE key = 'money_asked' AND value <> '{}'"), 0);

  // Two that were one row: the bank's own line is a payment still, with its amount and its day.
  await lunch(x);
  bank(x, { ref: 'A-2', text: 'WREN CAFE 0123', minor: -2_450 });
  assert.deepEqual(payments(x), [books, ['Wren Cafe', 'A-2', null, null]]);
  await deletes(x);
  assert.equal(x.count("SELECT count(*) FROM cards WHERE body LIKE '%Wren Cafe%'"), 0);
  assert.deepEqual(payments(x), [books, ['WREN CAFE 0123', null, null, null]]);
  const back = x.held(PAYMENTS).find((r) => r['ref'] === 'A-2');
  assert.deepEqual([back?.['amount'], back?.['source']], [eur(-2_450), 'file']);
});

const usd = (minor: number): JsonObject => ({ minor, currency: 'USD' });
test('pairs.parts: what a bank splits or books in another currency is found, never sure, and not made up by chance', () => {
  const said = { ref: 'said-0123456789abcdef', date: '2024-04-05', amount: eur(-10_000), text: 'Wren Hotel' };
  const line = (ref: string, minor: number, text: string, more: Values = {}): { data: Values } => ({
    data: { ...{ account: 'Current 7', ref, date: '2024-04-06', amount: eur(minor), text }, ...more },
  });
  const cases: [string, Values, { data: Values }[], string[]][] = [
    [
      'two that name the place',
      {},
      [line('B', -4_000, 'CITY TAX'), line('A', -6_000, 'WREN HOTEL')],
      ['A + B'],
    ],
    [
      'three of them',
      {},
      [line('A', -6_000, 'WREN HOTEL'), line('B', -3_000, 'Wren Hotel Bar'), line('C', -1_000, 'CITY TAX')],
      ['A + B + C'],
    ],
    [
      'the same place, though the owner said another word',
      { text: 'dinner' },
      [line('A', -9_000, 'OTTER GRILL'), line('B', -1_000, 'OTTER GRILL TIP', { date: '2024-04-08' })],
      ['A + B'],
    ],
    ['a cent too little', {}, [line('A', -6_000, 'WREN HOTEL'), line('B', -3_999, 'WREN HOTEL')], []],
    ['a cent too much', {}, [line('A', -6_000, 'WREN HOTEL'), line('B', -4_001, 'WREN HOTEL')], []],
    [
      'one of them too late',
      {},
      [line('A', -6_000, 'WREN HOTEL'), line('B', -4_000, 'WREN HOTEL', { date: '2024-04-12' })],
      [],
    ],
    [
      'two accounts',
      {},
      [line('A', -6_000, 'WREN HOTEL'), line('B', -4_000, 'WREN HOTEL', { account: 'Savings' })],
      [],
    ],
    ['one is a refund', {}, [line('A', -11_000, 'WREN HOTEL'), line('B', 1_000, 'WREN HOTEL')], []],
    ['four parts', {}, ['A', 'B', 'C', 'D'].map((ref) => line(ref, -2_500, 'WREN HOTEL')), []],
    [
      'no place, one day, and only these two',
      { text: 'gift' },
      [line('A', -6_000, 'Otter Books'), line('B', -4_000, 'Finch Paper')],
      ['A + B'],
    ],
    [
      'no place, and two days',
      { text: 'gift' },
      [line('A', -6_000, 'Otter Books'), line('B', -4_000, 'Finch Paper', { date: '2024-04-07' })],
      [],
    ],
    [
      'no place, and two pairs of them',
      { text: 'gift' },
      [
        ...[line('A', -6_000, 'Otter Books'), line('B', -4_000, 'Finch Paper')],
        ...[line('C', -7_000, 'Larkwing'), line('D', -3_000, 'Rent')],
      ],
      [],
    ],
    [
      'no place, and the owner has said no to other lines already',
      { text: 'gift', other_than: 'C' },
      [line('A', -6_000, 'Otter Books'), line('B', -4_000, 'Finch Paper')],
      [],
    ],
    [
      'the owner said that these two are others',
      { other_than: 'A + B' },
      [line('A', -6_000, 'WREN HOTEL'), line('B', -4_000, 'WREN HOTEL'), line('C', -4_000, 'WREN HOTEL')],
      ['A + C'],
    ],
    ['another currency at the place', {}, [line('A', 0, 'WREN HOTEL', { amount: usd(-10_870) })], ['A']],
    ['another currency elsewhere', {}, [line('A', 0, 'OTTER BOOKS', { amount: usd(-10_870) })], []],
    [
      'another currency a week later',
      {},
      [line('A', 0, 'WREN HOTEL', { amount: usd(-10_870), date: '2024-04-12' })],
      [],
    ],
    ['another currency, and it was got', {}, [line('A', 0, 'WREN HOTEL', { amount: usd(10_870) })], []],
  ];
  for (const [what, own, lines, meant] of cases) {
    const got = samePayments([{ data: { ...said, ...own } }], lines);
    assert.deepEqual(got.sure, [], what);
    const names = got.open.flatMap((o) =>
      o.meant.map((g) => togetherAs(g.map((l) => textOf(l.data['ref'])))),
    );
    assert.deepEqual(names, meant, what);
  }
  // One line of the whole amount that names the place is the payment, whatever else adds up to it.
  const whole = [
    line('A', -10_000, 'WREN HOTEL'),
    line('B', -6_000, 'WREN HOTEL'),
    line('C', -4_000, 'WREN HOTEL'),
  ];
  const { sure, open } = samePayments([{ data: said }], whole);
  assert.deepEqual([sure.length, open.length], [1, 0]);
});

const hotel = (x: MoneyLab): Promise<string> =>
  x.tries('Paid 100 euros at Wren Hotel', pay({ amount: eur(-10_000), text: 'Wren Hotel' }));
const PARTS: BankLine[] = [
  { ref: 'A-1', text: 'WREN HOTEL 0123', minor: -6_000 },
  { ref: 'A-2', text: 'City tax', minor: -4_000 },
];
const parts = [
  ['City tax', null, null, null],
  ['WREN HOTEL 0123', null, null, null],
];

test('pairs.split: a payment that the bank booked in two lines is asked once with both, and only the answer joins them', async (t) => {
  const x = await moneyLab(t);
  assert.equal(await hotel(x), 'ok');
  const [said = assert.fail()] = x.records(PAYMENTS);
  bank(x, ...PARTS);
  const today = x.today();
  const both = `WREN HOTEL 0123, ${today}, -60.00 EUR + City tax, ${today}, -40.00 EUR`;
  assert.deepEqual(options(x), [both, 'None of them']);
  assert.match(textOf(x.openCards('question')[0]?.body['prompt']), /Which of these at your bank is it\?$/);
  assert.deepEqual(payments(x), [...parts, ['Wren Hotel', null, 'A-1 + A-2', null]]);
  bank(x, { ref: 'A-3', text: 'Rent', minor: -90_000 });
  await x.crash();
  assert.equal(x.openCards('question').length, 1, 'it is asked once');

  // Cut off between the answer and the rows: the next start finishes it, and not a part of it.
  let rows = 0;
  watchFaults((p) => {
    if (p === 'tracker_after_row' && ++rows > 0) throw new Error('cut');
  });
  try {
    answers(x, both);
  } finally {
    watchFaults(null);
  }
  assert.equal(rows, 1, 'it was cut off');
  assert.equal(x.held(PAYMENTS).length, 4);
  await x.crash();
  const rent = ['Rent', null, null, null];
  assert.deepEqual(payments(x), [rent, ['Wren Hotel', 'A-1\nA-2', null, null]]);
  assert.deepEqual(x.row(said.id).data, {
    ...said.data,
    ...{
      account: 'Current 7',
      bank_ref: 'A-1\nA-2',
      bank_text: 'WREN HOTEL 0123\nCity tax',
      bank_date: today,
    },
  });
  await x.tapNotice('tracker_filled');
  const apart = [parts[0], rent, parts[1], ['Wren Hotel', null, null, 'A-1 + A-2']];
  assert.deepEqual(payments(x), apart, 'Undo brings both lines back');
  await x.crash();
  assert.deepEqual([payments(x), x.openCards('question')], [apart, []], 'and nobody asks again');
});

test('pairs.split_back: a no, a line that the owner brings back, and a purge each leave every line of the bank', async (t) => {
  const x = await moneyLab(t);
  await hotel(x);
  bank(x, ...PARTS);
  answers(x, 'None of them');
  const apart = [...parts, ['Wren Hotel', null, null, 'A-1 + A-2']];
  assert.deepEqual([payments(x), x.openCards('question')], [apart, []]);

  await x.tries('Paid 50 euros at Otter Grill', pay({ amount: eur(-5_000), text: 'Otter Grill' }));
  const grill = [
    { ref: 'B-1', text: 'OTTER GRILL', minor: -4_500 },
    { ref: 'B-2', text: 'OTTER GRILL TIP', minor: -500 },
  ];
  bank(x, ...grill);
  answers(x, options(x)[0] ?? '');
  assert.equal(x.held(PAYMENTS).length, 4, 'one row for the grill');
  bank(x, { ref: 'B-1', text: 'OTTER GRILL', minor: -4_500 });
  const all = [
    parts[0],
    ['OTTER GRILL TIP', null, null, null],
    ['OTTER GRILL', null, null, null],
    ['Otter Grill', null, null, 'B-1 + B-2'],
    ...[parts[1], apart[2]],
  ];
  assert.deepEqual(payments(x), all, 'one of its lines is back, so the other one is too');

  await x.tries('Paid 30 euros at Finch Paper', pay({ amount: eur(-3_000), text: 'Finch Paper' }));
  bank(
    x,
    { ref: 'C-1', text: 'FINCH PAPER', minor: -2_000 },
    { ref: 'C-2', text: 'FINCH PAPER', minor: -1_000 },
  );
  answers(x, options(x)[0] ?? '');
  await deletes(x);
  const finch = ['FINCH PAPER', null, null, null];
  assert.deepEqual(payments(x), [parts[0], finch, finch, ...all.slice(1)]);
});

test('pairs.abroad: a payment that was booked in another currency is asked with its amount, and keeps both', async (t) => {
  const x = await moneyLab(t);
  await x.tries('Paid 20 dollars at Wren Cafe', pay({ amount: usd(-2_000), text: 'Wren Cafe' }));
  bank(
    x,
    { ref: 'A-1', text: 'WREN CAFE 0123', minor: -1_841 },
    { ref: 'A-2', text: 'Otter Books', minor: -1_850 },
  );
  const today = x.today();
  assert.deepEqual(options(x), [`WREN CAFE 0123, ${today}, -18.41 EUR`, 'None of them']);
  const [, , marked] = payments(x) as string[][];
  assert.deepEqual(marked, ['Wren Cafe', null, 'A-1', null]);
  answers(x, options(x)[0] ?? '');
  const row = x.held(PAYMENTS).find((r) => r['text'] === 'Wren Cafe');
  assert.deepEqual(
    [row?.['amount'], row?.['bank_amount'], row?.['source'], x.held(PAYMENTS).length],
    [usd(-2_000), eur(-1_841), 'owner', 2],
  );
  assert.match(
    textOf(x.openCards('notice').at(-1)?.body['text']),
    /one payment of -20\.00 USD, booked as -18\.41 EUR\./,
  );
  await x.tapNotice('tracker_filled');
  const [, , apart] = payments(x) as string[][];
  assert.deepEqual(apart, ['Wren Cafe', null, null, 'A-1']);
  assert.ok(x.held(PAYMENTS).every((r) => (r['bank_amount'] ?? null) === null));
});

test('sums.twice: code adds the payments up, leaves out what may be there twice, and says how much and why', async (t) => {
  const x = await moneyLab(t);
  await coffee(x);
  bank(
    x,
    { ref: 'A-1', text: 'Otter Books', minor: -350 },
    { ref: 'A-2', text: 'Rent', minor: -90_000 },
    { ref: 'A-3', text: 'Salary', minor: 200_000 },
  );
  await x.tries('Paid 20 dollars for gum', pay({ amount: usd(-2_000), text: 'gum' }));
  const asks = async (more: JsonObject = {}): Promise<JsonObject> => {
    const [seen] = await x.does(x.talk, 'What did I pay?', [
      'tracker',
      { op: 'query', collection: PAYMENTS, ...more },
    ]);
    assert.ok(seen);
    assert.equal(seen.isError, false, seen.text);
    return seen.value;
  };
  // One row on the page, and the sums are of all of them. No currency goes into another.
  const all = await asks({ limit: 1 });
  assert.deepEqual(all['sums'], [
    { field: 'amount', sum: '1096.50 EUR', rows: 3, belowZero: '-903.50 EUR', aboveZero: '2000.00 EUR' },
    { field: 'amount', sum: '-20.00 USD', rows: 1 },
  ]);
  const left = all['leftOut'] as JsonObject;
  assert.deepEqual([left['rows'], left['amounts']], [1, ['-3.50 EUR']]);
  assert.match(textOf(left['why']), /another row has already.*Say how many were left out/);

  // The rows that a bot chooses are added up by the same code.
  const idOf = (text: string): string =>
    x.records(PAYMENTS).find((r) => r.data['text'] === text)?.id ?? assert.fail(text);
  const two = await asks({ ids: [idOf('coffee'), idOf('Otter Books')] });
  assert.deepEqual(two['sums'], [{ field: 'amount', sum: '-3.50 EUR', rows: 1 }]);
  const [odd] = await x.does(x.talk, 'And these?', [
    'tracker',
    { op: 'query', collection: PAYMENTS, ids: ['rec_none'] },
  ]);
  assert.match(odd?.text ?? '', /ids names a row that is not there/);

  // Whoever adds up in another way, as a view does, finds no amount there and the reason beside it.
  const rows = x.store.readTx((r) => {
    const [bot = ''] = findCollection(r, 'work', PAYMENTS)?.schema.writers ?? [];
    const q = { space: 'work', collection: PAYMENTS, bot, limit: 50 } as const;
    return x.port('trackers').rows(r, { ...q, forSums: true }).rows;
  });
  const doubted = rows.find((r) => r.data['text'] === 'coffee');
  assert.deepEqual(
    [doubted?.data['amount'], doubted?.data['maybe_same_as']],
    [null, '-3.50 EUR, maybe the same as A-1'],
  );

  answers(x, 'None of them');
  const both = await asks({ where: [{ field: 'amount', op: 'eq', value: eur(-350) }] });
  assert.deepEqual(
    [both['sums'], both['leftOut']],
    [[{ field: 'amount', sum: '-7.00 EUR', rows: 2 }], undefined],
  );
});
