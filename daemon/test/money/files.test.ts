import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { decoded, readCsv } from '../../src/documents/csv/read.ts';
import { type WholeArgs, wholeTable } from '../../src/documents/query/whole.ts';
import { columnNames, readExport } from '../../src/money/views/file-import.ts';
import type { ReadList } from '../../src/trackers/keeper.ts';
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
}
/** An export as the tool reads it: the parser finds the table, and the part of money reads it. */
async function read(slug: string, text: string, more: More = {}): Promise<ReadList> {
  const { columns = {}, every = {}, words = '', there = [], table } = more;
  const schema = shippedTemplates().find((x) => x.slug === slug) ?? assert.fail(slug);
  const names = [...columnNames(slug), ...Object.keys(columns)];
  const whole = await wholeTable(readCsv(decoded(Buffer.from(text)), false, TODAY), {
    ...{ most: 2_000, names },
    ...(table === undefined ? {} : { table }),
  });
  return readExport(
    { collection: { space: 'work', slug, schema }, table: whole, columns, every, words },
    { today: TODAY, there, accounts: there },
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
    ['one name twice', 'twice', 'holdings', depot.replace('Otter Rail', 'Wren Foods')],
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
