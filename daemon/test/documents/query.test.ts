import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Content, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, csv, refuses, tablesIn } from './support/books.ts';

const n = (d: string | number) => ({ n: String(d) });
const T = 'Data!A1:B';

test('query.exact: 0.1 added 10,000 times is 1,000', async () => {
  const rows: Content[][] = [
    ['K', 'V'],
    ...Array.from({ length: 10_000 }, (_, i): Content[] => [`k${i}`, 0.1]),
  ];
  const r = await ask(oneSheet(rows), {
    table: `${T}10001`,
    measures: [
      { fn: 'sum', column: 'V', as: 'sum' },
      { fn: 'avg', column: 'V', as: 'mean' },
      { fn: 'count', as: 'rows' },
      { fn: 'min', column: 'V', as: 'least' },
      { fn: 'count_distinct', column: 'K', as: 'kinds' },
    ],
  });
  assert.deepEqual(
    [r.rows, r.exact, r.total],
    [[[n(1000), n('0.1'), n(10000), n('0.1'), n(10000)]], true, 1],
  );
});

/** The same draw each time: a test that fails can be run again. */
function drawn(seed: number): (most: number) => number {
  let x = seed;
  return (most) => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) % most;
}

test('query.exact: 1,000 random tables have no wrong sum, average, least or most, in each form of number', async () => {
  const next = drawn(451);
  let wrong = 0;
  for (let i = 0; i < 1000; i++) {
    const places = next(5);
    const groups = new Map<string, bigint[]>();
    const lines = Array.from({ length: 2 + next(30) }, () => {
      const units = BigInt(next(10_000_000)) * (next(4) === 0 ? -1n : 1n);
      const key = `g${next(4)}`;
      groups.set(key, [...(groups.get(key) ?? []), units]);
      return { key, units };
    });
    const digits = (u: bigint, mark: string, group = ''): string => {
      const text = (u < 0n ? -u : u).toString().padStart(places + 1, '0');
      const whole = text.slice(0, text.length - places).replace(/\B(?=(\d{3})+$)/g, group);
      return `${u < 0n ? '-' : ''}${whole}${places === 0 ? '' : mark + text.slice(-places)}`;
    };
    const plain = (u: bigint): string => {
      const text = digits(u, '.');
      return places === 0 ? text : text.replace(/\.?0+$/, '');
    };
    const kind = i % 3;
    // A last line that is neither word nor number of its own, so that chance makes no total of the last row.
    const bytes =
      kind === 0
        ? oneSheet([['Key', 'V'], ...lines.map((l): Content[] => [l.key, `#raw:${digits(l.units, '.')}`])])
        : csv(
            [
              'Key;V',
              ...lines.map(
                (l) => `${l.key};${kind === 1 ? digits(l.units, ',', '.') : digits(l.units, '.', ',')}`,
              ),
            ].join('\r\n'),
          );
    const table = `${kind === 0 ? 'Data' : 'Sheet1'}!A1:B${lines.length + 1}`;
    const r = await ask(bytes, {
      ...{
        table,
        totals: 'keep',
        groupBy: ['Key'],
        read: [{ column: 'V', decimal: kind === 1 ? ',' : '.' }],
      },
      measures: [
        { fn: 'sum', column: 'V', as: 'sum' },
        { fn: 'min', column: 'V', as: 'least' },
        { fn: 'max', column: 'V', as: 'most' },
        { fn: 'count', column: 'V', as: 'n' },
      ],
    });
    const right = [...groups].map(([key, all]) => {
      const sorted = [...all].sort((a, b) => (a < b ? -1 : 1));
      return [
        key,
        plain(all.reduce((a, b) => a + b, 0n)),
        plain(sorted[0] ?? 0n),
        plain(sorted.at(-1) ?? 0n),
        String(all.length),
      ];
    });
    const got = r.rows.map((row) =>
      row.map((v) =>
        typeof v === 'object' && v !== null && 'n' in v
          ? v.n.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
          : v,
      ),
    );
    const same =
      JSON.stringify(got) === JSON.stringify(right.map((row) => row.map((x) => (x === '-0' ? '0' : x))));
    if (!same || !r.exact) {
      wrong++;
      if (wrong === 1) assert.deepEqual(got, right, `table ${i}`);
    }
  }
  assert.equal(wrong, 0);
});

test('query.status: a cell without a sure value is listed in a filter, a join and a sum, and never a zero', async () => {
  const rows: Content[][] = [
    ['Id', 'V', 'Kind'],
    ['a', 5, 'x'],
    ['b', { f: 'Z1' }, 'x'],
    ['c', { f: '1/0', v: '#DIV/0!', t: 'e' }, 'y'],
    ['d', { f: 'SUM(B2:B2)', v: 99 }, 'y'],
    ['e', 7, { f: 'Z2' }],
    ['f', 'n/a', 'x'],
  ];
  const book = makeBook({
    sheets: [
      { name: 'Data', rows },
      {
        name: 'Other',
        rows: [
          ['Kind', 'Label'],
          ['x', 'first'],
          ['y', 'second'],
        ],
      },
    ],
  });
  const table = 'Data!A1:C7';
  const all = await ask(book, { table, measures: [{ fn: 'sum', column: 'V', as: 's' }] });
  assert.deepEqual(
    [all.rows, all.exact, all.leftOut],
    [
      [[n(12)]],
      false,
      {
        count: 4,
        first: [
          { ref: 'B3', why: 'no_value' },
          { ref: 'B4', why: 'error' },
          { ref: 'B5', why: 'differs' },
          { ref: 'B7', why: 'not_a_number' },
        ],
      },
    ],
  );
  const filter = await ask(book, { table, columns: ['Id'], where: [{ field: 'V', op: 'gt', value: 1 }] });
  assert.deepEqual([filter.rows, filter.exact, filter.leftOut.count], [[['a'], ['e']], false, 4]);
  // A condition that surely fails settles the row, whatever the other cell would be.
  const settled = await ask(book, {
    table,
    columns: ['Id'],
    where: [
      { field: 'V', op: 'gt', value: 1 },
      { field: 'Id', op: 'eq', value: 'a' },
    ],
  });
  assert.deepEqual([settled.rows, settled.exact], [[['a']], true]);
  const join = await ask(book, {
    table,
    columns: ['Id', 'Label'],
    where: [{ field: 'Id', op: 'in', value: ['a', 'e'] }],
    lookup: { table: 'Other!A1:B3', on: ['Kind', 'Kind'], take: ['Label'] },
  });
  assert.deepEqual(
    [join.rows, join.exact, join.leftOut.first],
    [
      [
        ['a', 'first'],
        ['e', null],
      ],
      false,
      [{ ref: 'C6', why: 'no_value' }],
    ],
  );
  const group = await ask(book, { table, groupBy: ['Kind'], measures: [{ fn: 'count', as: 'n' }] });
  assert.deepEqual(
    [group.rows, group.leftOut.first],
    [
      [
        ['x', n(3)],
        ['y', n(2)],
      ],
      [{ ref: 'C6', why: 'no_value' }],
    ],
  );
  const listed = await ask(book, { table, columns: ['Id', 'V'] });
  assert.deepEqual(listed.rows.slice(1, 4), [
    ['b', null],
    ['c', null],
    // As the app stored it, though its cells add up to something else.
    ['d', n(99)],
  ]);
  assert.equal(listed.exact, false);
});

test('query.status: 60 cells that were left out are paged, and so are the rows', async () => {
  const bytes = oneSheet([
    ['K', 'V'],
    ...Array.from({ length: 100 }, (_, i): Content[] => [`k${i}`, i < 60 ? { f: 'Z1' } : 1]),
  ]);
  const q = { table: `${T}101`, measures: [{ fn: 'sum' as const, column: 'V', as: 's' }] };
  let r = await ask(bytes, { ...q, totals: 'keep' });
  assert.deepEqual(r.rows, [[n(40)]]);
  const refs = [...r.leftOut.first];
  while (r.leftOut.next !== undefined)
    refs.push(...(r = await ask(bytes, { ...q, totals: 'keep', after: r.leftOut.next })).leftOut.first);
  assert.deepEqual([refs.length, new Set(refs.map((x) => x.ref)).size, r.leftOut.count], [60, 60, 60]);
  const page = await ask(bytes, { table: `${T}101`, columns: ['K'], limit: 60 });
  const rest = await ask(bytes, { table: `${T}101`, columns: ['K'], limit: 60, after: page.next ?? '' });
  assert.deepEqual(
    [page.rows.length, rest.rows.length, rest.next, rest.rows.at(-1)],
    [60, 40, undefined, ['k99']],
  );
});

test('query: a key that occurs twice refuses a join, and one that is meant says how the rows grew', async () => {
  const book = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: [
          ['Order', 'Customer'],
          ['o1', 'Ada'],
          ['o2', 'ben '],
          ['o3', 'Eve'],
        ],
      },
      {
        name: 'People',
        rows: [
          ['Name', 'City'],
          ['Ada', 'Rom'],
          ['Ada', 'Oslo'],
          ['Ben', 'Wien'],
        ],
      },
    ],
  });
  const lookup = { table: 'People!A1:B4', on: ['Customer', 'Name'] as [string, string], take: ['City'] };
  await refuses(ask(book, { table: 'Data!A1:B4', lookup }), /1 keys occur more than once.*"Ada"/);
  const r = await ask(book, { table: 'Data!A1:B4', lookup: { ...lookup, many: true } });
  assert.deepEqual(r.rows, [
    ['o1', 'Ada', 'Rom'],
    ['o1', 'Ada', 'Oslo'],
    ['o2', 'ben ', 'Wien'],
    ['o3', 'Eve', null],
  ]);
  assert.match(r.notes.join(), /3 rows became 4/);
  assert.match(r.notes.join(), /1 row has no partner.*"Eve"/);
  const missing = await ask(book, {
    table: 'Data!A1:B4',
    columns: ['Customer'],
    lookup: { ...lookup, many: true },
    where: [{ field: 'City', op: 'empty' }],
  });
  assert.deepEqual(missing.rows, [['Eve']]);
  const ids = makeBook({
    sheets: [
      {
        name: 'Data',
        rows: [
          ['Id', 'V'],
          [1, 2],
        ],
      },
      {
        name: 'B',
        rows: [
          ['Id', 'W'],
          ['1', 'x'],
        ],
      },
    ],
  });
  assert.ok(
    (
      await ask(ids, { table: 'Data!A1:B2', lookup: { table: 'B!A1:B2', on: ['Id', 'Id'], take: ['W'] } })
    ).rows[0]?.includes('x'),
    'digits in texts of a whole column are numbers',
  );
});

test('query: two currencies are never added, by format, by sign or by a column of their own', async () => {
  const money = oneSheet([
    ['K', 'Price'],
    ['a', { v: 5, z: '#,##0.00 [$€-407]' }],
    ['b', { v: 6, z: '[$$-409]#,##0.00' }],
    ['c', { v: 7.5, z: '#,##0.00 [$€-407]' }],
  ]);
  const sum = { table: `${T}4`, measures: [{ fn: 'sum' as const, column: 'Price', as: 'sum' }] };
  await refuses(ask(money, sum), /"Price" counts in EUR and \$.*Group by "Price.unit"/);
  const by = await ask(money, { ...sum, groupBy: ['Price.unit'] });
  assert.deepEqual(by.rows, [
    ['EUR', n('12.5')],
    ['$', n(6)],
  ]);
  const one = await ask(money, { ...sum, where: [{ field: 'Price.unit', op: 'eq', value: 'EUR' }] });
  assert.deepEqual([one.rows, one.units], [[[n('12.5')]], { sum: 'EUR' }]);

  // Receipts with decimal commas, two currencies and one that was given back.
  const receipts = csv(
    'Datum;Betrag\n31.01.2026;1.234,50 €\n05.01.2026;-34,50 €\n12.02.2026;20,00 $\n13.02.2026;1,05 €\n',
  );
  const months = await ask(receipts, {
    table: 'Sheet1!A1:B5',
    groupBy: ['Datum.month', 'Betrag.unit'],
    measures: [{ fn: 'sum', column: 'Betrag', as: 'Summe' }],
    sort: [{ field: 'Datum.month', dir: 'asc' }],
  });
  assert.deepEqual(months.rows, [
    ['2026-01', 'EUR', n(1200)],
    ['2026-02', '$', n(20)],
    ['2026-02', 'EUR', n('1.05')],
  ]);
  assert.match(months.notes.join(), /unit of "Summe" is another one in some rows/);

  const beside = csv('Amount,Currency\n5,EUR\n6,USD\n');
  const mixed = await ask(beside, {
    table: 'Sheet1!A1:B3',
    measures: [{ fn: 'sum', column: 'Amount', as: 's' }],
  });
  assert.match(mixed.notes.join(), /"Currency" says EUR, USD/);
});

test('query: hidden rows, merged cells, texts that are numbers and words in two spellings are said', async () => {
  const bytes = oneSheet(
    [
      ['Region', 'March'],
      ['North', '1200'],
      ['North', '1300'],
      [null, '50'],
      ['north ', '2'],
      ['South', '7'],
    ],
    { hiddenRows: [3], merges: ['A3:A4'] },
  );
  const [t] = await tablesIn(bytes);
  assert.deepEqual([t?.columns[1]?.type, t?.columns[1]?.note], ['number', 'numbers_as_text']);
  const q = { table: `${T}6`, measures: [{ fn: 'sum' as const, column: 'March', as: 's' }] };
  const all = await ask(bytes, { ...q, groupBy: ['Region'] });
  assert.deepEqual(all.rows, [
    ['North', n(2550)],
    ['north ', n(2)],
    ['South', n(7)],
  ]);
  assert.equal(all.hiddenRowsIncluded, 1);
  const notes = all.notes.join('\n');
  for (const words of [
    /5 cells of "March" hold text/,
    /1 empty cell of "Region" was read as the name above it, whose merged cell covers them?.* "s" is 2500 for North/,
    /more than one spelling, as "North" and "north "/,
  ])
    assert.match(notes, words);
  const north = await ask(bytes, { ...q, where: [{ field: 'Region', op: 'eq', value: 'north' }] });
  assert.deepEqual(north.rows, [[n(2552)]], 'a word is found in each spelling, also below its merged cell');
  assert.equal(north.exact, false);
  const seen = await ask(bytes, { ...q, visibleOnly: true });
  assert.deepEqual([seen.rows, seen.hiddenRowsIncluded], [[[n(1259)]], 0]);
});

test('query: conditions read numbers, days and marks as what they are', async () => {
  const bytes = csv('Id;Day;V\n007;31.01.2026;1,5\n7;01.02.2026;2,5\n008;28.02.2026;\n');
  const ids = async (
    field: string,
    op: 'eq' | 'lte' | 'gt' | 'ne' | 'empty' | 'in' | 'contains',
    value?: string | number | (string | number)[],
  ) =>
    (
      await ask(bytes, {
        table: 'Sheet1!A1:C4',
        columns: ['Id'],
        where: [{ field, op, ...(value === undefined ? {} : { value }) }],
      })
    ).rows.flat();
  assert.deepEqual(await ids('Id', 'eq', '007'), ['007']);
  assert.deepEqual(await ids('Id', 'eq', 7), ['7']);
  assert.deepEqual(await ids('Day', 'lte', '2026-02-01'), ['007', '7']);
  assert.deepEqual(await ids('V', 'gt', 1.5), ['7']);
  assert.deepEqual(await ids('V', 'eq', '1.50'), ['007']);
  assert.deepEqual(await ids('V', 'empty'), ['008']);
  assert.deepEqual(await ids('V', 'ne', 2.5), ['007', '008']);
  assert.deepEqual(await ids('Id', 'in', ['008', '7']), ['7', '008']);
  assert.deepEqual(await ids('Day.month', 'eq', '2026-02'), ['7', '008']);
  assert.deepEqual(await ids('C', 'gt', 0), ['007', '7'], 'a letter stands for a column that no name says');
  await refuses(ids('Day', 'gt', 'March'), /holds days: give one as/);
  await refuses(ids('V', 'gt', '1,5'), /digits with a point/);
  await refuses(ids('Nothing', 'eq', 1), /has no column "Nothing". It has "Id", "Day", "V"/);
  await refuses(ask(bytes, { table: 'Sheet1!A1:Z9' }), /there is no table/);
  await refuses(
    ask(csv('A;B\n1.234;x\n5.678;y\n'), {
      table: 'Sheet1!A1:B3',
      measures: [{ fn: 'sum', column: 'A', as: 's' }],
    }),
    /read two ways.*read: \[\{column, decimal/,
  );
});

test('query: an answer keeps to 4,000 tokens and goes on where it stopped', async () => {
  const long = 'word '.repeat(300);
  const bytes = oneSheet([
    ['K', 'Text'],
    ...Array.from({ length: 80 }, (_, i): Content[] => [`k${i}`, `${long}${i}`]),
  ]);
  const keys: unknown[] = [];
  let after: string | undefined;
  do {
    const r = await ask(bytes, { table: `${T}81`, limit: 200, ...(after === undefined ? {} : { after }) });
    assert.ok(Buffer.byteLength(JSON.stringify(r)) / 3.5 <= 4000);
    keys.push(...r.rows.map((x) => x[0]));
    after = r.next;
  } while (after !== undefined);
  assert.equal(keys.length, 80);
  assert.equal(new Set(keys).size, 80);
});
