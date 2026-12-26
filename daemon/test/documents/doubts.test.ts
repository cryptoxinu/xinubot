import assert from 'node:assert/strict';
import { test } from 'node:test';
import { find } from '../../src/documents/query/look.ts';
import type { CellValue, SheetQuery } from '../../src/documents/types.ts';
import { type Content, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, csv, describe, openBook, tablesIn } from './support/books.ts';

/**
 * The cases of the second look of the audit. `exact` beside a wrong figure is the one thing that may never be; a word
 * where nothing can be meant otherwise is a fault too, though a smaller one.
 */
interface Said {
  rows: (string | null)[][];
  exact: boolean;
  notes: string;
}
const plain = (v: CellValue): string | null =>
  v === null || typeof v === 'string' ? v : typeof v === 'object' ? Object.values(v).join('') : String(v);
async function answer(bytes: Buffer, q: Partial<SheetQuery> & { by?: string; of?: string }): Promise<Said> {
  const { by, of, ...more } = q;
  const [t] = await tablesIn(bytes);
  const r = await ask(bytes, {
    table: t?.id ?? '',
    ...(of === undefined ? {} : { measures: [{ fn: 'sum', column: of, as: 's' }] }),
    ...(by === undefined ? {} : { groupBy: [by] }),
    ...more,
  });
  return { rows: r.rows.map((row) => row.map(plain)), exact: r.exact, notes: r.notes.join('\n') };
}
/** The one figure of an answer, and whether it is exact. */
const figure = async (
  bytes: Buffer,
  q: Parameters<typeof answer>[1],
): Promise<[string | null, boolean, string]> => {
  const r = await answer(bytes, q);
  return [r.rows[0]?.[0] ?? null, r.exact, r.notes];
};
const when = (field: string, value: string | number | string[], op: 'eq' | 'in' | 'lt' | 'gte' = 'eq') => ({
  where: [{ field, op, value }],
});
const count = { measures: [{ fn: 'count' as const, as: 'n' }] };

test('doubts.totals: a total is found by its numbers, wherever it stands and whatever it is called', async () => {
  const sales: Content[][] = [
    ['North', 'Lamp', 120_345, 31],
    ['North', 'Desk', 98_210, 12],
    ['South', 'Lamp', 233_481, 45],
    ['South', 'Vase', 160_309, 27],
  ];
  const [first, second, third, fourth] = sales as [Content[], Content[], Content[], Content[]];
  const head: Content[] = ['Region', 'Item', 'Sales', 'Pieces'];
  const total = (name: string | null, ...of: Content[][]): Content[] => [
    ...[name, null],
    ...[2, 3].map((i) => of.reduce((n, r) => n + Number(r[i]), 0)),
  ];
  for (const name of [
    'Overall',
    'Totalt',
    'Summa',
    'Celkem',
    'Toplam',
    'Σ',
    'Tot.',
    'All',
    'Endbetrag',
    null,
  ]) {
    const above = await figure(oneSheet([head, total(name, ...sales), ...sales]), { of: 'Sales' });
    const below = await figure(
      oneSheet([head, ...sales, total(name, ...sales), ['Source: the shop itself']]),
      { of: 'Sales' },
    );
    const parts = await figure(
      oneSheet([
        ...[head, first, second, total(name, first, second)],
        ...[third, fourth, total(name, third, fourth)],
      ]),
      { of: 'Sales' },
    );
    for (const [place, [sum, exact, notes]] of Object.entries({ above, below, parts })) {
      assert.equal(sum, '612345', `${name}, ${place}: ${notes}`);
      if (!exact) assert.match(notes, /With (?:it|them), "s" is 1224690\. Say totals:/);
    }
  }

  // The outline form of a pivot table: the name of a region over its products.
  const pivot = oneSheet([
    ['Row Labels', 'Sales'],
    ...[
      ['North', 218_555],
      ['Lamp', 120_345],
      ['Desk', 98_210],
    ],
    ...[
      ['South', 393_790],
      ['Lamp', 233_481],
      ['Vase', 160_309],
    ],
    ['Grand Total', 612_345],
  ]);
  for (const totals of [undefined, 'leave_out'] as const) {
    const [sum] = await figure(pivot, { of: 'Sales', ...(totals === undefined ? {} : { totals }) });
    assert.equal(sum, '612345', String(totals));
  }

  const [ends, , notes] = await figure(csv('Item,Amount\na,10\nb,20\nc,60\nAverage,30\nCount,3\n'), {
    of: 'Amount',
  });
  assert.equal(ends, '90', notes);
  for (const f of ['SUM(Data!B2:B3)', 'SUMIF(A2:A3,"*",B2:B3)', 'SUM(Amounts)']) {
    const [sum, exact, said] = await figure(
      oneSheet([
        ['Item', 'Amount'],
        ['a', 10],
        ['b', 25],
        ['z', { f, v: 35 }],
        ['c', 4],
        ['d', 9],
      ]),
      { of: 'Amount' },
    );
    assert.ok(sum === '48' || !exact, `${f}: ${sum}, ${said}`);
  }
});

test('doubts.totals: a grand total that also is the sum of its last rows by chance hides no total among them', async () => {
  // 95 + 80 + 160 + 335 + 80 is 750 as well, and the 335 is the total of East.
  const bytes = oneSheet([
    ['Region', 'Item', 'Sales'],
    ...[
      ['South', null, 35],
      [null, 'Candle', 35],
    ],
    ...[
      ['West', null, 380],
      [null, 'Candle', 120],
      [null, 'Vase', 180],
      [null, 'Rug', 80],
    ],
    ...[
      ['East', null, 335],
      [null, 'Candle', 160],
      [null, 'Sofa', 80],
      [null, 'Vase', 95],
    ],
    ['Grand total', null, 750],
  ]);
  const max = { measures: [{ fn: 'max' as const, column: 'Sales', as: 'm' }] };
  const [most, isExact, notes] = await figure(bytes, { ...max, ...when('Region', 'East') });
  assert.deepEqual([most, isExact], ['160', false]);
  assert.match(notes, /335/);
});

test('doubts.totals: "Total income" is a kind of row where the file has many of them, and who asks for it gets it', async () => {
  const kinds = csv(
    'Year,Trade,Variable,Value\n' +
      ['2020,Farms', '2020,Mines', '2021,Farms', '2021,Mines']
        .map(
          (k, i) => `${k},Total income,${900 + i * 31}\n${k},Wages,${411 + i * 17}\n${k},Fuel,${97 + i * 5}`,
        )
        .join('\n') +
      '\n',
  );
  for (const totals of [undefined, 'leave_out'] as const) {
    const more = totals === undefined ? {} : { totals };
    assert.deepEqual(
      (await figure(kinds, { of: 'Value', ...when('Variable', 'Total income'), ...more })).slice(0, 2),
      ['3786', true],
    );
    assert.deepEqual(
      (await figure(kinds, { of: 'Value', ...when('Variable', 'Wages'), ...more })).slice(0, 2),
      ['1746', true],
    );
  }
  const each = await answer(kinds, { of: 'Value', by: 'Variable' });
  assert.deepEqual([each.rows[0], each.exact], [['Total income', '3786'], true], each.notes);
  const [, exact, notes] = await figure(kinds, { of: 'Value' });
  assert.equal(exact, false, 'all kinds together');
  assert.match(notes, /4 rows .*"s" is/);
});

test('doubts.times: months and quarters are read as such, in conditions and for the order', async () => {
  const of = (...times: string[]): Buffer =>
    csv(`When,V\n${times.map((t, i) => `${t},${10 + i}`).join('\n')}\n`);
  const months = of('Jan 2024', 'Feb 2024', 'Mar 2024', 'Apr 2024');
  const n = async (bytes: Buffer, value: string | number): Promise<unknown[]> =>
    (await figure(bytes, { ...count, ...when('When', value) })).slice(0, 2);
  for (const value of ['2024-03', 'March 2024', '03/2024'])
    assert.deepEqual(await n(months, value), ['1', true], value);
  assert.deepEqual(await n(of('Q1 2024', 'Q2 2024'), '2024-Q1'), ['1', true]);
  for (const value of [6, '6', 'Jun', 'June'])
    assert.deepEqual(await n(of('May', 'June', 'July'), value), ['1', true]);
  const latest = { sort: [{ field: 'When', dir: 'desc' as const }], limit: 1 };
  assert.deepEqual((await answer(months, latest)).rows, [['Apr 2024', '13']]);
  assert.deepEqual((await answer(of('Q4 2023', 'Q1 2024', 'Q2 2023'), latest)).rows, [['Q1 2024', '11']]);
  assert.deepEqual((await answer(of('Week 9', 'Week 10', 'Week 2'), latest)).rows, [['Week 10', '11']]);
  assert.equal((await answer(of('Jan 2024', 'later', 'Q2 2024'), latest)).exact, false);
  assert.deepEqual((await figure(months, { of: 'V', ...when('When', '2024-03', 'gte') })).slice(0, 2), [
    '25',
    true,
  ]);
  // Without the year of the cells the answer is the likely one, and says so.
  const [june, isExact, notes] = await figure(of('June 2023', 'July 2023', 'June 2024'), {
    ...count,
    ...when('When', 'June'),
  });
  assert.deepEqual([june, isExact], ['2', false]);
  assert.match(notes, /was taken for that of every year/);
});

test('doubts.values: a value that no cell has is told with cells that are near it', async () => {
  const phones = csv('Name,Phone\nAda,+44 20 7946 0958\nBen,+44 20 7946 0123\n');
  const [none, exact, notes] = await figure(phones, { ...count, ...when('Phone', '+44 2079460958') });
  assert.deepEqual([none, exact], ['0', false]);
  assert.match(notes, /No cell of "Phone" is .* Near it: B2 is "\+44 20 7946 0958"/);
  const cards = csv('Name,Card\nAda,4111111111111111\nBen,4222222222222222\n');
  assert.equal((await figure(cards, { ...count, ...when('Card', 4222222222222220) }))[1], false);
  assert.deepEqual((await figure(cards, { ...count, ...when('Card', '4222222222222222') })).slice(0, 2), [
    '1',
    true,
  ]);
  const names = csv('City,V\nRome,1\nOslo,2\n');
  assert.match(
    (await figure(names, { ...count, ...when('City', 'Paris') }))[2],
    /No cell of "City" is "Paris"/,
  );
  assert.deepEqual((await figure(names, { ...count, ...when('City', 'rome ') })).slice(0, 2), ['1', true]);
});

test('doubts.years: a year of two digits that lies ahead is told with the years, and one that is past is not', async () => {
  for (const days of [
    ['12-Mar-45', '3-Apr-52'],
    ['31/12/45', '30/11/52'],
  ]) {
    const born = csv(`Name,Born\nAda,${days[0]}\nBen,${days[1]}\n`);
    const [, exact, notes] = await figure(born, { ...count, ...when('Born', '1960-01-01', 'lt') });
    assert.equal(exact, false);
    assert.match(notes, /2 days of "Born" .* read as 2045-2052/);
    const map = await describe(born);
    assert.deepEqual([map.exact, /"Born" \(2 as 2045-2052\)/.test(map.warnings.join())], [false, true]);
  }
  const past = csv('Name,Closed\nAda,12-Mar-11\nBen,3-Apr-09\n');
  assert.deepEqual((await figure(past, { ...count, ...when('Closed', '2010-01-01', 'lt') })).slice(0, 2), [
    '1',
    true,
  ]);
});

test('doubts.rows: what goes on below a table counts with it, and an empty cell below a name is that name', async () => {
  const rows: Content[][] = [
    ['Item', 'Qty'],
    ['a', 1],
    ['b', 2],
    ['c', 4],
    ['d', 8],
  ];
  const [below, isExact, notes] = await figure(oneSheet(rows, { tables: [{ name: 'T', ref: 'A1:B3' }] }), {
    of: 'Qty',
  });
  assert.deepEqual([below, isExact], ['15', false]);
  assert.match(
    notes,
    /2 rows below the end of the named table were counted: A4:B4, A5:B5\. Without them, "s" is 3\./,
  );
  const words = await figure(oneSheet([...rows.slice(0, 3), [], ['c', 'n/a'], ['d', 8]]), { of: 'Qty' });
  assert.deepEqual(words.slice(0, 2), ['11', false]);

  const once = oneSheet([
    ['Group', 'Item', 'Qty'],
    ['X', 'a', 1],
    [null, 'b', 2],
    ['Y', 'c', 4],
    [null, 'd', 8],
  ]);
  const each = await answer(once, { of: 'Qty', by: 'Group' });
  assert.deepEqual(
    [each.rows, each.exact],
    [
      [
        ['X', '3'],
        ['Y', '12'],
      ],
      false,
    ],
  );
  assert.match(
    each.notes,
    /2 empty cells of "Group" were read as the name above them\. Read as empty, "s" is 1 for X/,
  );
  assert.deepEqual((await figure(once, { of: 'Qty', ...when('Group', 'X') })).slice(0, 2), ['3', false]);
  assert.deepEqual(
    (await figure(once, { of: 'Qty' })).slice(0, 2),
    ['15', true],
    'nobody asked for the groups',
  );
  // An amount that was written as a text names no rows, so an empty cell below it is empty.
  const texts = oneSheet([
    ['Item', 'Paid', 'Qty'],
    ['a', '1,250.00 EUR', 1],
    ['b', null, 2],
    ['c', '980.50 EUR', 4],
    ['d', 'open', 8],
    ['e', null, 64],
  ]);
  const paid = await answer(texts, { of: 'Qty', by: 'Paid' });
  assert.deepEqual([paid.rows.length, paid.exact], [4, true], paid.notes);
});

test('doubts.shares: a bare 1 among shares is told as 100% where one percent would give another answer', async () => {
  const bytes = oneSheet([
    ['Item', 'Share'],
    ...[0.004, 0.01, 0.25, 0.6, 1].map((v, i): Content[] => [`k${i}`, { v, z: '0.0%' }]),
  ]);
  const share = (value: string | number, op: 'lt' | 'gte' | 'eq' = 'lt') => ({
    ...count,
    ...when('Share', value, op),
  });
  const [all, isExact, notes] = await figure(bytes, share(1));
  assert.deepEqual([all, isExact], ['4', false]);
  assert.match(
    notes,
    /"Share" holds shares, so 1 was read as 100%\. Say "1%" if one percent is meant, or "100%"/,
  );
  assert.deepEqual((await figure(bytes, share('1', 'gte'))).slice(0, 2), ['1', false]);
  assert.deepEqual((await figure(bytes, share(1, 'eq'))).slice(0, 2), ['1', false]);
  assert.deepEqual((await figure(bytes, share('100%'))).slice(0, 2), ['4', true]);
  assert.deepEqual((await figure(bytes, share('1%'))).slice(0, 2), ['1', true]);
  assert.deepEqual((await figure(bytes, share(0.25))).slice(0, 2), ['2', true]);
  const small = oneSheet([
    ['Item', 'Share'],
    ['a', { v: 0.002, z: '0.0%' }],
    ['b', { v: 0.004, z: '0.0%' }],
  ]);
  assert.deepEqual((await figure(small, share(1))).slice(0, 2), ['2', true], 'both readings give the same');
});

test('doubts.units: two currencies or units in one figure are told, by the rows that were kept', async () => {
  const sold = (name: string, ...all: string[]): Buffer =>
    csv(
      `Land,Item,Amount,${name}\n${all.map((c, i) => `${i < 2 ? 'DE' : 'XX'},i${i},${i + 5},${c}`).join('\n')}\n`,
    );
  for (const [name, ...all] of [
    ['Currency', 'Euro', 'Euro', 'US Dollar'],
    ['Currency', 'EUR', 'EUR', 'BTC'],
    ['Currency', 'KES', 'KES', 'UGX', 'TZS'],
    ['Unit', 'kg', 'kg', 'g'],
    ['Einheit', 'Karton', 'Karton', 'Palette'],
  ] as const) {
    const bytes = sold(name, ...all);
    const [, exact, notes] = await figure(bytes, { of: 'Amount' });
    assert.equal(exact, false, all.join());
    assert.match(notes, new RegExp(`"${name}" says .*are put together`));
    assert.deepEqual((await figure(bytes, { of: 'Amount', ...when('Land', 'DE') })).slice(0, 2), [
      '11',
      true,
    ]);
    assert.equal((await answer(bytes, { of: 'Amount', by: name })).exact, true);
  }
  const book = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: [
          ['Land', 'Amount'],
          ['DE', 5],
          ['US', 7],
          ['FR', 9],
        ],
      },
      {
        name: 'Lands',
        rows: [
          ['Land', 'Currency'],
          ['DE', 'EUR'],
          ['US', 'USD'],
          ['FR', 'EUR'],
        ],
      },
    ],
  });
  for (const take of [['Currency'], []]) {
    const lookup = { table: 'Lands!A1:B4', on: ['Land', 'Land'] as [string, string], take };
    assert.equal(
      (await figure(book, { of: 'Amount', lookup }))[1],
      false,
      'the currency stands in the other table',
    );
    const kept = when('Land', ['DE', 'FR'], 'in');
    assert.deepEqual((await figure(book, { of: 'Amount', lookup, ...kept })).slice(0, 2), ['14', true]);
  }
});

test('doubts.cells: cells merged across two columns, rows with two partners and rows of units', async () => {
  const across = oneSheet(
    [
      ['Item', 'Q1', 'Q2'],
      ['a', 5, 1],
      ['b', 7, null],
      ['c', 3, 1],
    ],
    { merges: ['B3:C3'] },
  );
  assert.deepEqual((await figure(across, { of: 'Q2' })).slice(0, 2), ['2', false]);
  assert.match((await figure(across, { of: 'Q2' }))[2], /1 merged cell lies over "Q2"/);
  assert.equal((await figure(across, { of: 'Q2', ...when('Item', ['a', 'c'], 'in') }))[1], true);

  const pairs = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: [
          ['Item', 'Qty'],
          ['a', 10],
          ['b', 5],
        ],
      },
      {
        name: 'Tags',
        rows: [
          ['Item', 'Tag'],
          ['a', 'x'],
          ['a', 'y'],
          ['b', 'x'],
        ],
      },
    ],
  });
  const lookup = { table: 'Tags!A1:B4', on: ['Item', 'Item'] as [string, string], take: ['Tag'], many: true };
  const [twice, isExact, notes] = await figure(pairs, { of: 'Qty', lookup });
  assert.deepEqual([twice, isExact], ['25', false]);
  assert.match(notes, /2 rows became 3, .* Counted once, "s" is 15\./);
  const x = await figure(pairs, { of: 'Qty', lookup, ...when('Tag', 'x') });
  assert.deepEqual(x.slice(0, 2), ['15', true]);

  const units = csv('Item,Weight,Price\n-,kg,EUR\nLamp,2,19\nDesk,30,240\n');
  assert.deepEqual((await figure(units, count)).slice(0, 2), ['2', true]);
  assert.deepEqual((await figure(units, { of: 'Price' })).slice(0, 2), ['259', true]);
});

test('doubts.forms: a bracket behind the sign of a currency, and groups of digits as in India', async () => {
  const back = csv('Item,Amount\na,"$1,000.00"\nb,"$(1,250.50)"\nc,"$2,000.00"\n');
  assert.deepEqual((await figure(back, { of: 'Amount' })).slice(0, 2), ['1749.5', true]);
  const lakh = csv('Item,Amount\na,"1,50,000"\nb,"12,75,500"\nc,"2,00,000.50"\n');
  assert.deepEqual((await figure(lakh, { of: 'Amount' })).slice(0, 2), ['1625500.5', true]);
  const read = [{ column: 'Amount', decimal: '.' as const }];
  assert.deepEqual((await figure(lakh, { of: 'Amount', read })).slice(0, 2), ['1625500.5', true]);
});

test('doubts.years: a century that is a guess is told by a search for a day and by an order that nobody sees', async () => {
  const born = (ada: string, ben: string): Buffer => csv(`Name,Born\nAda,${ada}\nBen,${ben}\n`);
  const [short, long] = [born('12-Mar-45', '3-Apr-11'), born('12-Mar-1945', '3-Apr-2011')];
  const oldest = (bytes: Buffer): Promise<Said> =>
    answer(bytes, { columns: ['Name'], sort: [{ field: 'Born', dir: 'asc' }], limit: 1 });
  const finds = async (bytes: Buffer, value: string) => {
    const r = await find(await openBook(bytes), { value });
    return { hits: r.hits.map((h) => h.ref), exact: r.exact, notes: r.notes.join('\n') };
  };
  const first = await oldest(short);
  assert.equal(first.exact, false, first.notes);
  assert.match(first.notes, /1 day of "Born" has a year of two digits and was read as 2045/);
  const gone = await finds(short, '1945-03-12');
  assert.deepEqual([gone.hits, gone.exact], [[], false], gone.notes);
  assert.match(gone.notes, /1 day of "Born" has a year of two digits and was read as 2045/);
  assert.equal((await finds(short, '2045-03-12')).exact, false);
  // The other day is sure, whatever the first one is.
  assert.deepEqual(await finds(short, '2011-04-03'), { hits: ['B3'], exact: true, notes: '' });

  const sure = await oldest(long);
  assert.deepEqual([sure.rows, sure.exact], [[['Ada']], true], sure.notes);
  const there = await finds(long, '1945-03-12');
  assert.deepEqual([there.hits, there.exact], [['B2'], true], there.notes);
});

test('doubts.units: a column named Unit that holds currencies says them of the prices beside it', async () => {
  const sold = (...all: string[]): Buffer =>
    csv(
      `Land,Item,Price,Unit\n${all.map((c, i) => `${i < 2 ? 'DE' : 'XX'},i${i},${i + 5},${c}`).join('\n')}\n`,
    );
  const bytes = sold('EUR', 'EUR', 'USD');
  const [, isExact, notes] = await figure(bytes, { of: 'Price' });
  assert.equal(isExact, false, notes);
  assert.match(notes, /"Unit" says EUR, USD: 2 currencies are put together/);
  assert.deepEqual((await figure(bytes, { of: 'Price', ...when('Land', 'DE') })).slice(0, 2), ['11', true]);
  // Measures beside a price are none of its currency.
  assert.equal((await figure(sold('kg', 'kg', 'g'), { of: 'Price' }))[1], true);
});
