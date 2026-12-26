import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { decoded, readCsv } from '../../src/documents/csv/read.ts';
import { type WholeArgs, wholeTable } from '../../src/documents/query/whole.ts';
import { columnNames, readExport } from '../../src/money/views/file-import.ts';
import { AskFirst, type ReadList } from '../../src/trackers/keeper.ts';
import { shippedTemplates } from '../../src/trackers/templates.ts';
import { type Values, textOf } from '../../src/trackers/types.ts';
import { exported } from './support.ts';

const TODAY = '2025-01-15';

interface More {
  columns?: Record<string, string>;
  every?: Values;
  words?: string;
  there?: Values[];
  table?: NonNullable<WholeArgs['table']>;
  zone?: string;
  accounts?: Values[];
  lots?: Values[];
  /** What the owner chooses when they are asked. */
  answer?: string;
}
/** An export as the tool reads it: the parser finds the table, and the part of money reads it. */
async function read(slug: string, text: string, more: More = {}): Promise<ReadList> {
  const { columns = {}, every = {}, words = '', there = [], table } = more;
  const { zone = 'UTC', accounts = there, lots = [], answer = null } = more;
  const schema = shippedTemplates().find((x) => x.slug === slug) ?? assert.fail(slug);
  const names = [...columnNames(slug), ...Object.keys(columns)];
  const whole = await wholeTable(readCsv(decoded(Buffer.from(text)), false, TODAY), {
    ...{ most: 2_000, names },
    ...(table === undefined ? {} : { table }),
  });
  return readExport(
    {
      ...{ collection: { space: 'work', slug, schema }, table: whole, columns, every, words },
      answered: () => answer,
    },
    { today: TODAY, zone, there, accounts, lots, keepsDays: true },
  );
}
/** The check that a file fails, or `read`. */
async function failed(slug: string, text: string, more?: More): Promise<string> {
  try {
    await read(slug, text, more);
    return 'read';
  } catch (e) {
    const { code, message, details } = e as { code?: string; message: string; details?: JsonObject };
    assert.equal(code, 'invalid_argument', message);
    return textOf(details?.['check'] ?? details?.['field']);
  }
}
/** The question that a file puts before anything of it is written. */
async function asks(slug: string, text: string, more?: More): Promise<[string, ...string[]]> {
  try {
    await read(slug, text, more);
  } catch (e) {
    if (e instanceof AskFirst) return [e.prompt, ...e.options];
    throw e;
  }
  return ['nothing'];
}
const eur = (minor: number): JsonObject => ({ minor, currency: 'EUR' });

test('rows.file: an export of a broker gives its holdings, with the day, the account and the total that it states', async () => {
  const got = await read('holdings', exported('larkwing-holdings.csv'));
  const own = { account: 'Larkwing depot' };
  const as_of = '2024-11-30';
  assert.deepEqual(
    got.rows.map(({ line, key, values, emptied }) => ({ line, ...key, ...values, emptied })),
    [
      { line: 7, ...own, instrument: 'Wren Foods', quantity: 40, cost: eur(3_100), as_of, emptied: 0 },
      { line: 8, ...own, instrument: 'Otter Rail', quantity: 12.5, cost: eur(8_025), as_of, emptied: 0 },
      { line: 9, ...own, instrument: 'Finch Paper', quantity: 100, cost: eur(410), as_of, emptied: 0 },
    ],
  );
  assert.equal(got.says, '3 holdings from Larkwing depot, 3,150.00 EUR as the file says.');
  // The money that lies there is no holding, and it is said that it was left out.
  assert.deepEqual([got.leftOut, got.unmapped, got.also], [1, ['Symbol'], []]);

  const other = await read('holdings', exported('otter-depot.csv'));
  assert.deepEqual(
    other.rows.map(({ key, values }) => [key['instrument'], values['quantity'], values['cost']]),
    [
      ['Zaunkönig AG', 1_200, eur(315)],
      ['Fink SE', 35, eur(12_000)],
    ],
  );
  assert.equal(other.says, '2 holdings from Otter 77, 9,270.50 EUR as the file says.');
});

test('rows.file: an export of a bank gives payments and the balance at its end, and the same again the same marks', async () => {
  const got = await read('money-transactions', exported('larkwing-bank.csv'));
  const gbp = (minor: number): JsonObject => ({ minor, currency: 'GBP' });
  assert.deepEqual(
    got.rows.map(({ values }) => values),
    [
      { date: '2024-03-02', amount: gbp(-85_000), text: 'Rent' },
      { date: '2024-03-15', amount: gbp(240_000), text: 'Salary' },
      { date: '2024-03-20', amount: gbp(-350), text: 'Coffee' },
      { date: '2024-03-20', amount: gbp(-350), text: 'Coffee' },
    ],
  );
  const refs = got.rows.map(({ key }) => textOf(key['ref']));
  assert.equal(new Set(refs).size, 4, 'two coffees on one day are two payments');
  assert.deepEqual(got.also, [
    {
      collection: 'money-accounts',
      list: {
        leftOut: 0,
        rows: [
          {
            ...{ line: 13, emptied: 0, key: { name: 'Current 4411' } },
            values: { balance: gbp(254_300), as_of: '2024-03-31' },
          },
        ],
      },
    },
  ]);
  assert.equal(
    got.says,
    '4 payments of Current 4411, from 2024-03-02 to 2024-03-20, 2,543.00 GBP at the end as the file says.',
  );
  // An export of a longer time knows the payments of the shorter one again.
  const longer = exported('larkwing-bank.csv')
    .replace('"1,000.00"', '"1,010.00"')
    .replace('2024-03-02', '2024-02-27,Books,10.00,,1000.00\n2024-03-02');
  assert.deepEqual(
    (await read('money-transactions', longer)).rows.slice(1).map(({ key }) => key['ref']),
    refs,
  );

  const other = await read('money-transactions', exported('otter-bank.csv'));
  assert.deepEqual(
    other.rows.map(({ key, values }) => [key, values['date'], values['amount']]),
    [
      [{ account: 'Girokonto 88', ref: 'A-1' }, '2024-04-02', eur(-90_000)],
      [{ account: 'Girokonto 88', ref: 'A-2' }, '2024-04-11', eur(310_000)],
      [{ account: 'Girokonto 88', ref: 'A-3' }, '2024-04-12', eur(-7_540)],
    ],
  );
});

test('rows.file: a file that fails a check gives no row, and the check is named', async () => {
  const [depot, bank, german] = ['larkwing-holdings.csv', 'larkwing-bank.csv', 'otter-bank.csv'].map(
    exported,
  );
  assert.ok(depot !== undefined && bank !== undefined && german !== undefined);
  const cases: [string, string, string, string, More?][] = [
    ['a wrong total', 'total', 'holdings', exported('wrong-total.csv')],
    [
      'a wrong end',
      'total',
      'money-transactions',
      bank
        .replace('"2,543.00"\n', '"2,544.00"\n')
        .replace(/Closing balance,.*/, 'Closing balance,"2,544.00"'),
    ],
    ['an amount that is none', 'cell', 'money-transactions', german.replace('-75,40', 'siebzig')],
    ['a quantity that is none', 'cell', 'holdings', depot.replace(',40,', ',forty,')],
    ['a day that is none', 'cell', 'money-transactions', german.replace('12.04.24', '99.99.24')],
    ['an unknown column', 'columns', 'money-transactions', german.replace('Betrag', 'Posten')],
    [
      'a wrong column for it',
      'cell',
      'money-transactions',
      german.replace('Betrag', 'Posten'),
      { columns: { Verwendungszweck: 'amount' } },
    ],
    ['a column that is not there', 'columns', 'holdings', depot, { columns: { Colour: 'cost' } }],
    ['no account', 'account', 'holdings', depot.replace('Account name:,Larkwing depot', ',')],
    ['no day', 'as_of', 'holdings', depot.replace('As of:,2024-11-30', ',')],
    ['a day to come', 'as_of', 'holdings', depot.replace('2024-11-30', '2025-11-30')],
    ['no currency', 'currency', 'holdings', depot.replace('Currency:,EUR', ',')],
    ['two tables', 'several', 'holdings', `${depot}\n${depot}`],
  ];
  for (const [what, check, slug, text, more] of cases) {
    if (check !== 'several') assert.equal(await failed(slug, text, more), check, what);
    else await assert.rejects(read(slug, text, more), /several tables/, what);
  }
  // The bot names the column, and every check holds.
  const named = await read('money-transactions', german.replace('Betrag', 'Posten'), {
    columns: { Posten: 'amount' },
  });
  assert.equal(named.rows.length, 3);
});

test('rows.file: what the file leaves out counts only as the owner said it', async () => {
  const bare = exported('larkwing-holdings.csv')
    .replace('Account name:,Larkwing depot', ',')
    .replace('Currency:,EUR', ',');
  const every = { account: 'Larkwing', currency: 'EUR' };
  const got = await read('holdings', bare, { every, words: 'My Larkwing export, all in euros' });
  assert.equal(got.says, '3 holdings from Larkwing, 3,150.00 EUR as the file says.');
  assert.equal(await failed('holdings', bare, { every, words: 'My export' }), 'every');
  assert.equal(
    await failed('holdings', bare, { every: { ...every, quantity: 5 }, words: 'Larkwing, euros' }),
    'every',
  );
  // What the owner has spoken of by a part of its name is the same row.
  const there = [{ instrument: 'Wren Foods', quantity: 30 }];
  const met = await read('holdings', exported('larkwing-holdings.csv'), { there });
  assert.deepEqual(met.rows[0]?.key, { instrument: 'Wren Foods' });
  assert.equal(met.rows[0]?.values['account'], 'Larkwing depot');
});

test('rows.file: several currencies are never added up, and it is said that the total could not be checked', async () => {
  const text = [
    'Account,Name,Quantity,Value,Currency,As of',
    'Lark 1,Wren,4,100.00,EUR,2024-12-01',
    'Lark 1,Finch,5,200.00,USD,2024-12-01',
    'Total,,,290.00,EUR,',
  ].join('\n');
  const got = await read('holdings', text);
  assert.equal(
    got.says,
    '2 holdings from Lark 1. Its total could not be checked, as it counts in several currencies.',
  );
  const accounts = await read(
    'money-accounts',
    'Bank,Account,Type,Balance,Currency,As of\nLark,Daily,bank,10.50,EUR,2024-12-01\nOtter,Card,card,-3.00,EUR,2024-12-01\n',
  );
  assert.deepEqual(
    accounts.rows.map(({ key, values }) => ({ ...key, ...values })),
    [
      { institution: 'Lark', name: 'Daily', kind: 'bank', balance: eur(1_050), as_of: '2024-12-01' },
      { institution: 'Otter', name: 'Card', kind: 'card', balance: eur(-300), as_of: '2024-12-01' },
    ],
  );
});

/** A bank whose days are written with slashes. */
const slashed = (days: readonly string[], currency = 'GBP'): string =>
  [
    'Account name,Current 7,,',
    ',,,',
    'Date,Description,Amount,Currency',
    ...days.map((day, i) => `${day},Payment ${i + 1},-${i + 1}.50,${currency}`),
  ].join('\n');
const daysOf = (got: ReadList): unknown[] => got.rows.map(({ values }) => values['date']);
/** What is kept of how this bank writes a day. */
const keptOf = (got: ReadList): unknown[] =>
  got.also
    .filter((x) => x.collection === 'money-accounts')
    .flatMap((x) => x.list.rows.flatMap((r) => r.values['dates'] ?? []));
const PAYMENTS = 'money-transactions';

test('days.file: one day that reads in one way only settles all the others of its file, and is kept for the bank', async () => {
  const cases: [string, string[], string[], string][] = [
    ['a day after the twelfth', ['05/04/2024', '13/04/2024'], ['2024-04-05', '2024-04-13'], 'day_first'],
    ['the other order', ['05/04/2024', '04/13/2024'], ['2024-05-04', '2024-04-13'], 'month_first'],
    ['a day to come', ['02/12/2024', '12/01/2025'], ['2024-12-02', '2025-01-12'], 'day_first'],
  ];
  for (const [what, days, are, kept] of cases) {
    // What the file itself shows counts more than what was kept, and more than the place.
    const other = kept === 'day_first' ? 'month_first' : 'day_first';
    for (const more of [
      {},
      { accounts: [{ name: 'Current 7', dates: other }] },
      { zone: kept === 'day_first' ? 'America/New_York' : 'Europe/London' },
    ]) {
      const got = await read(PAYMENTS, slashed(days), more);
      assert.deepEqual([daysOf(got), keptOf(got)], [are, [kept]], what);
      assert.doesNotMatch(got.says, /dates/, what);
    }
  }
  // Another column of the same file shows it as well as its own does.
  const lots = [
    'Account,Name,Quantity,Average cost,Purchase date,Currency,As of',
    'Depot,Wren Foods,10,20.00,25/02/2023,EUR,05/04/2024',
  ].join('\n');
  assert.equal((await read('holdings', lots)).rows[0]?.values['as_of'], '2024-04-05');
});

test('days.place: the zone of the owner and the language of the file settle it, and the owner is told', async () => {
  const one = ['05/04/2024'];
  const british = await read(PAYMENTS, slashed(one), { zone: 'Europe/London' });
  assert.deepEqual([daysOf(british), keptOf(british)], [['2024-04-05'], []], 'a guess is not kept');
  assert.match(british.says, / Its dates were read with the day first\.$/);
  const american = await read(PAYMENTS, slashed(one, 'USD'), { zone: 'America/Chicago' });
  assert.deepEqual(daysOf(american), ['2024-05-04']);
  assert.match(american.says, / with the month first\.$/);
  const german = 'Konto;Giro 7\n;\nBuchungstag;Verwendungszweck;Betrag;Währung\n05/04/2024;Miete;-9,00;EUR';
  assert.deepEqual(daysOf(await read(PAYMENTS, german, { zone: 'America/Chicago' })), ['2024-04-05']);
  // Money of another country than the zone: nobody can say.
  for (const [zone, currency] of [
    ['Europe/London', 'USD'],
    ['America/Chicago', 'GBP'],
    ['Asia/Tokyo', 'JPY'],
  ] as const)
    assert.match((await asks(PAYMENTS, slashed(one, currency), { zone }))[0], /^What day is/, zone);
});

test('days.asked: what nothing settles is one question with both days written out, and the answer is kept for the bank', async () => {
  const days = slashed(['05/04/2024', '06/04/2024']);
  const both = ['5 April 2024 (day first)', '4 May 2024 (month first)'];
  assert.deepEqual(await asks(PAYMENTS, days), [
    'What day is 05/04/2024 in the files of Current 7?',
    ...both,
  ]);
  for (const [answer, are, dates] of [
    [both[0], ['2024-04-05', '2024-04-06'], 'day_first'],
    [both[1], ['2024-05-04', '2024-06-04'], 'month_first'],
  ] as const) {
    const got = await read(PAYMENTS, days, { answer: answer ?? '' });
    assert.deepEqual([daysOf(got), keptOf(got)], [are, [dates]]);
    // The next file of this account, or of another one at the same bank, asks nothing.
    const accounts = [
      { institution: 'Lark', name: 'Savings', dates },
      { institution: 'Lark', name: 'Current 7' },
    ];
    const next = await read(PAYMENTS, days, { accounts });
    assert.deepEqual([daysOf(next), keptOf(next)], [are, []]);
  }
  const elsewhere = { accounts: [{ institution: 'Otter', name: 'Savings', dates: 'day_first' }] };
  assert.equal((await asks(PAYMENTS, days, elsewhere)).length, 3, 'another bank says nothing of this one');
});

const LOTS = 'holding-lots';
const lotted = (...lines: string[]): string =>
  ['Account,Name,Quantity,Average cost,Market value,Purchase date,Currency,As of', ...lines].join('\n');
const OF_WREN = [
  'Depot,Wren Foods,30,,900.00,Various,EUR,2024-12-30',
  'Depot,Wren Foods,10,20.00,300.00,2023-02-01,EUR,2024-12-30',
  'Depot,Wren Foods,20,26.00,600.00,2024-05-06,EUR,2024-12-30',
];
const FINCH = 'Depot,Finch Paper,5,4.00,25.00,2024-01-02,EUR,2024-12-30';
const lotsOf = (got: ReadList): Values[] =>
  got.also
    .filter((x) => x.collection === LOTS)
    .flatMap((x) => x.list.rows.map(({ key, values }) => ({ ...key, ...values })));

test('lots.kept: lots of one thing stay lots with their own day and price, and the holding is their sum', async () => {
  const as_of = '2024-12-30';
  const wren = { account: 'Depot', instrument: 'Wren Foods', as_of };
  const lots = [
    { ...wren, lot: '2023-02-01 at 20.00 EUR', quantity: 10, cost: eur(2_000), bought: '2023-02-01' },
    { ...wren, lot: '2024-05-06 at 26.00 EUR', quantity: 20, cost: eur(2_600), bought: '2024-05-06' },
    {
      ...{ account: 'Depot', instrument: 'Finch Paper', lot: '2024-01-02 at 4.00 EUR', quantity: 5 },
      ...{ cost: eur(400), bought: '2024-01-02', as_of },
    },
  ];
  // With a line for all of them, and without one.
  for (const from of [0, 1]) {
    const got = await read('holdings', lotted(...OF_WREN.slice(from), FINCH, 'Total,,,,925.00,,,'));
    assert.deepEqual(
      got.rows.map(({ key, values }) => ({ ...key, ...values })),
      [
        { ...wren, quantity: 30, cost: null },
        { account: 'Depot', instrument: 'Finch Paper', quantity: 5, cost: eur(400), as_of },
      ],
    );
    assert.deepEqual(lotsOf(got), lots);
    assert.equal(got.says, '2 holdings from Depot, with 3 lots, 925.00 EUR as the file says.');
  }
  // Without a day the price tells one from another.
  const depot = exported('larkwing-holdings.csv').replace('Otter Rail', 'Wren Foods');
  const plain = await read('holdings', depot);
  assert.deepEqual(
    [plain.rows.map(({ values }) => values['quantity']), lotsOf(plain).map((x) => x['lot'])],
    [
      [52.5, 100],
      ['at 31.00 EUR', 'at 80.25 EUR'],
    ],
  );
});

test('lots.refused: only what does not add up is refused, and it says which line', async () => {
  const wrong = lotted(...OF_WREN.map((x) => x.replace('Foods,20,', 'Foods,21,')));
  assert.equal(await failed('holdings', wrong), 'lots');
  await assert.rejects(read('holdings', wrong), /line 2 says 30 of Wren Foods, and its lots add up to 31/);
  const worth = lotted(...OF_WREN.map((x) => x.replace('600.00', '700.00')));
  await assert.rejects(read('holdings', worth), /in line 2 is not the sum of its lots/);

  // Two lines that say the same count only when a total of the file has them both in it.
  const alike = Array.from({ length: 2 }, () => 'Depot,Finch Paper,5,4.00,25.00,,EUR,2024-12-30');
  assert.equal(await failed('holdings', lotted(...alike)), 'twice');
  await assert.rejects(read('holdings', lotted(...alike)), /lines 2 and 3 of the file say the same/);
  assert.equal(await failed('holdings', lotted(...alike, 'Total,,,,25.00,,,')), 'total');
  const proved = await read('holdings', lotted(...alike, 'Total,,,,50.00,,,'));
  assert.deepEqual(
    lotsOf(proved).map((x) => x['lot']),
    ['at 4.00 EUR', 'at 4.00 EUR (2)'],
  );
  const open = [10, 10, 20].map((n) => `Depot,Finch Paper,${n},,,,EUR,2024-12-30`);
  assert.equal(await failed('holdings', lotted(...open)), 'lots', 'their sum, or one more of them');
});

test('lots.sold: a lot that the newer file does not have goes, and an older file changes none', async () => {
  const sold = { account: 'Depot', instrument: 'Wren Foods', lot: '2022-01-01 at 9.00 EUR' };
  const text = lotted(...OF_WREN);
  const now = await read('holdings', text, { lots: [{ ...sold, quantity: 3, as_of: '2024-11-30' }] });
  assert.deepEqual([now.also[0]?.gone, lotsOf(now).length], [[sold], 2]);
  const older = await read('holdings', text, { lots: [{ ...sold, quantity: 3, as_of: '2025-01-10' }] });
  assert.deepEqual(older.also, []);
});

test('pairs.again: a line of the bank that is one with what the owner said goes to that row again', async () => {
  const said = { account: 'Girokonto 88', ref: 'said-0123456789abcdef', bank_ref: 'A-3' };
  const got = await read(PAYMENTS, exported('otter-bank.csv'), { there: [said], accounts: [] });
  assert.deepEqual(
    got.rows.map(({ key }) => key['ref']),
    ['A-1', 'A-2', said.ref],
  );
  assert.deepEqual(got.rows[2]?.values, { bank_ref: 'A-3', bank_text: 'Strom', bank_date: '2024-04-12' });

  // Two lines that are one payment say so once, and none of them stands for the whole of it.
  const bank = { bank_ref: 'A-2\nA-3', bank_text: 'Miete\nStrom', bank_date: '2024-04-12' };
  const both = await read(PAYMENTS, exported('otter-bank.csv'), {
    there: [{ ...said, ...bank }],
    accounts: [],
  });
  assert.deepEqual(
    both.rows.map(({ key }) => key['ref']),
    ['A-1', said.ref],
  );
  assert.deepEqual([both.rows[1]?.values, both.leftOut], [bank, got.leftOut]);
  // What was booked in another currency than the owner had said is kept beside their amount.
  const dollars = { ...said, amount: { minor: -9_000, currency: 'USD' } };
  const abroad = await read(PAYMENTS, exported('otter-bank.csv'), { there: [dollars], accounts: [] });
  const [, , line] = (await read(PAYMENTS, exported('otter-bank.csv'), { there: [], accounts: [] })).rows;
  assert.ok(line?.values['amount']);
  assert.deepEqual(abroad.rows[2]?.values['bank_amount'], line.values['amount']);
});
