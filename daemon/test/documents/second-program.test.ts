import assert from 'node:assert/strict';
import { describe as group, it } from 'node:test';
import type { AppendRows, LocalChange } from '../../src/documents/edits.ts';
import type { NewSheet } from '../../src/documents/make/spec.ts';
import type { TableInfo } from '../../src/documents/types.ts';
import { files } from '../fixtures/workbooks/edits.ts';
import { csv, openBook, tablesIn } from './support/books.ts';
import { chartIn } from './support/drawn.ts';
import { madeFile } from './support/made.ts';
import { changed, n } from './support/rows.ts';
import { type Worked, differences, saidIn } from './support/same-book.ts';
import { PROGRAM, savedAgain } from './support/second-program.ts';
import { certificate, partsOf, signedBy, withPart } from './support/signed-office.ts';
import { byCommand } from '../../../tools/src/skips.ts';

interface Meant {
  bytes: Buffer;
  /** The value of each formula that hangs on the edit, worked out by hand. */
  worked?: Worked;
}
/** What nobody can hold against a file: a pivot table, which is drawn anew, the day and the chance of the moment, and habits. */
const WITHOUT: Record<string, RegExp> = {
  'pivot.xlsx': /^Pivot!/,
  'volatile.xlsx': /^Data!(?:B1|C1) value/,
  // A sum over cells leaves out a truth value in Excel, and counts it as 1 in LibreOffice.
  'boolean-blank-cell.xlsx': /^Data!E1 value/,
};

/** Opens each file in the second program, has it worked out and saved, and says what is no longer the same. */
async function told(all: ReadonlyMap<string, Meant>): Promise<string[]> {
  const back = await savedAgain(new Map([...all].map(([name, { bytes }]) => [name, bytes])));
  const out: string[] = [];
  for (const [name, { bytes, worked = {} }] of all) {
    const saved = back.get(name);
    if (saved === undefined) out.push(`${name} was not opened`);
    else {
      const without = Object.entries(WITHOUT).find(([file]) => name.endsWith(file))?.[1];
      const said = differences(await saidIn(bytes), await saidIn(saved), {
        ...{ worked, ...(without === undefined ? {} : { without }) },
      });
      out.push(...said.map((s) => `${name}: ${s}`));
    }
  }
  return out;
}
const fixture = (file: string): Buffer =>
  [...files(false)].find((f) => f.file === file)?.bytes ?? assert.fail(file);

/** A row for a table by what its columns hold: a 2 in each column of numbers. */
const rowFor = (table: TableInfo): AppendRows['rows'][number] =>
  Object.fromEntries(
    table.columns.flatMap((c) => {
      if (c.formula) return [];
      if (c.type === 'number' || c.type === 'percent') return [[c.name, n(2)]];
      if (c.type === 'date' || c.type === 'datetime') return [[c.name, { date: '2026-03-10' }]];
      return [[c.name, c.type === 'bool' ? true : 'new x']];
    }),
  );
async function withRows(old: Buffer, count: number, after?: number): Promise<Buffer> {
  const table = (await tablesIn(old))[0] ?? assert.fail('it has a table');
  const rows = Array.from({ length: count }, () => rowFor(table));
  const place = after === undefined ? {} : { after };
  return (await changed(old, [{ op: 'append', table: table.id, rows, ...place }])).bytes;
}
/** The sales sheet with rows of 2 pieces at 2 each. Before: 55 pieces for 1,823.75 in 10 rows, 3 of them lamps. */
const salesWith = (count: number): Worked => ({
  ...Object.fromEntries(Array.from({ length: count }, (_, i) => [`Data!D${12 + i}`, 4])),
  ...{ [`Data!B${13 + count}`]: 55 + 2 * count, [`Data!D${13 + count}`]: 1823.75 + 4 * count },
  ...{ [`Data!E${13 + count}`]: 3, 'Summary!B1': 1823.75 + 4 * count },
  'Summary!B2': (55 + 2 * count) / (10 + count),
});

const COSTS: NewSheet = {
  name: 'Costs',
  columns: [
    ...[{ name: 'Item' }, { name: 'Due' }, { name: 'Months' }, { name: 'Rate', type: 'percent' as const }],
    ...[{ name: 'Amount', unit: 'EUR', decimals: 2 }, { name: 'Paid' }],
    { name: 'All', type: 'number' as const, unit: 'EUR', decimals: 2 },
  ],
  rows: [
    ['Rent', { date: '2027-01-05' }, n(12), n('0.19'), n('1450.5'), true, { formula: '=E2*C2' }],
    ['007', { date: '2027-02-28' }, n(1), n(0), n(-20), false, { formula: '=E3*C3' }],
  ],
};
const COSTS_WORKED = { 'Costs!G2': 17406, 'Costs!G3': -20 };

const skip =
  PROGRAM === undefined
    ? byCommand('no second program', 'daemon/test/documents/second-program.test.ts')
    : false;
group('second: LibreOffice opens our workbooks, works them out and finds what we meant', { skip }, () => {
  it('second.cells: each edit of a cell, in every kind of file that takes one', async () => {
    const all = new Map<string, Meant>();
    for (const { file, bytes, cases } of files(false))
      for (const c of cases.filter((x) => x.refuse === undefined)) {
        // A function that only an add-in knows has no value here.
        if (Object.values(c.derived).includes('?')) continue;
        const changes = c.changes.map(({ sheet, ref, value }): LocalChange => ({
          op: 'set',
          sheet,
          cells: [{ ref, value }],
        }));
        const done = await changed(bytes, changes, { name: file });
        all.set(`${c.edit}-${file}`, { bytes: done.bytes, worked: c.derived });
      }
    assert.ok(all.size >= 40, String(all.size));
    assert.deepEqual(await told(all), []);
  });

  it('second.rows: rows added to a table with all below going down, in every kind of file that takes them', async () => {
    const all = new Map<string, Meant>();
    for (const [file, more] of [
      ...['chart', 'formats', 'validations', 'comments', 'image', 'sparklines', 'custom-xml', 'slicer'].map(
        (name) => [`${name}.xlsx`, () => ({})] as const,
      ),
      ...[['pivot.xlsx', () => ({})] as const, ['macro.xlsm', () => ({})] as const],
      ['table-totals.xlsx', () => ({})] as const,
      ['names.xlsx', (count: number) => ({ [`Data!D${14 + count}`]: 273 })] as const,
      [
        'table.xlsx',
        (count: number) => ({ 'Summary!B4': 55 + 2 * count, 'Summary!C4': 561.5 + 2 * count }),
      ] as const,
    ])
      for (const count of [1, 12])
        all.set(`${count}-${file}`, {
          bytes: await withRows(fixture(file), count),
          worked: { ...salesWith(count), ...more(count) },
        });
    assert.deepEqual(await told(all), []);
  });

  it('second.between: rows put between two others, with sums that hold them and all below going down', async () => {
    const all = new Map<string, Meant>();
    for (const file of ['formats.xlsx', 'validations.xlsx', 'custom-xml.xlsx', 'macro.xlsm', 'table.xlsx'])
      for (const count of [1, 12]) {
        const of = salesWith(count);
        const worked = Object.fromEntries(
          Object.entries(of).map(([at, v]) => {
            const row = Number(/^Data!D(\d+)$/.exec(at)?.[1] ?? 0);
            // The new sums stand behind row 5 now, and not behind row 11.
            return [row > 11 && row < 12 + count ? `Data!D${row - 6}` : at, v];
          }),
        );
        const more =
          file === 'table.xlsx' ? { 'Summary!B4': 55 + 2 * count, 'Summary!C4': 561.5 + 2 * count } : {};
        all.set(`${count}-${file}`, {
          bytes: await withRows(fixture(file), count, 5),
          worked: { ...worked, ...more },
        });
      }
    assert.deepEqual(await told(all), []);
  });

  it('second.signed: a copy without its digital signature, with a cell changed and with a row added', async (t) => {
    const old = signedBy(fixture('custom-xml.xlsx'), certificate(t));
    const table = { sheet: 'Data', range: 'A1:E11', headerRows: 1 };
    const row = { Item: 'new x', Qty: n(2), Price: n(2), Note: 'y' };
    const o = { onSigned: 'take_out' } as const;
    const all = new Map<string, Meant>([
      [
        'cell.xlsx',
        await changed(old, [{ op: 'set', sheet: 'Data', cells: [{ ref: 'E3', value: 'seen' }] }], o),
      ],
      [
        'row.xlsx',
        {
          bytes: (await changed(old, [{ op: 'append', table, rows: [row] }], o)).bytes,
          worked: salesWith(1),
        },
      ],
    ]);
    assert.deepEqual(await told(all), []);
  });

  it('second.new: a new workbook, one with totals, one from words of a stranger, and one that got a row', async () => {
    const { columns, rows } = COSTS;
    const sums = columns.map((c) =>
      c.name === 'Amount' || c.name === 'Months' ? { ...c, total: 'sum' } : c,
    );
    const plain = await madeFile({ kind: 'xlsx', sheets: [COSTS, { ...COSTS, name: "Year '27" }] });
    const strange = [{ name: 'A', columns: [{ name: 'x' }], rows: [['=1+1'], ['+49 170 1'], ['@ann']] }];
    const all = new Map<string, Meant>([
      [
        'plain.xlsx',
        {
          bytes: plain,
          worked: { ...COSTS_WORKED, "Year '27!G2": 17406, "Year '27!G3": -20 },
        },
      ],
      [
        'totals.xlsx',
        {
          bytes: await madeFile({
            kind: 'xlsx',
            sheets: [{ ...COSTS, columns: sums as typeof columns, rows }],
          }),
          worked: { ...COSTS_WORKED, 'Costs!C4': 13, 'Costs!E4': 1430.5 },
        },
      ],
      ['strange.xlsx', { bytes: await madeFile({ kind: 'xlsx', sheets: strange }, true) }],
      [
        'one-more.xlsx',
        {
          bytes: await withRows(await madeFile({ kind: 'xlsx', sheets: [COSTS] }), 1),
          worked: { ...COSTS_WORKED, 'Costs!G4': 4 },
        },
      ],
    ]);
    assert.deepEqual(await told(all), []);
  });

  it('second.csv: a text file with a cell changed, with a line added, and a new one', async () => {
    const old = csv('Item,Day,Sum,Note\nTea,2026-01-05,"1,000.50",\nBread,2026-01-06,"3.00","a, b"\n');
    const name = 'list.csv';
    const row = { Item: 'Käse "alt"', Day: { date: '2026-01-07' }, Sum: n('2500.25') };
    const columns = ['Item', 'Due', 'Months', 'Rate', 'Amount'].map((title) => ({ name: title }));
    const sheets = [{ name: 'Costs', columns, rows: COSTS.rows.map((r) => r.slice(0, 5)) }];
    const all = new Map([
      [
        'cell.csv',
        (
          await changed(old, [{ op: 'set', sheet: 'Sheet1', cells: [{ ref: 'C2', value: n('1234.5') }] }], {
            name,
          })
        ).bytes,
      ],
      [
        'line.csv',
        (await changed(old, [{ op: 'append', table: 'Sheet1!A1:D3', rows: [row] }], { name })).bytes,
      ],
      ['new.csv', await madeFile({ kind: 'csv', sheets })],
    ]);
    const back = await savedAgain(all);
    for (const [file, bytes] of all) {
      const saved = back.get(file) ?? assert.fail(`${file} was not opened`);
      assert.deepEqual(await valuesIn(saved, 'book.xlsx'), await valuesIn(bytes, file), file);
    }
  });

  it('second.arrange: rows taken out and sorted, with the names, rules and formats that hold all of them', async () => {
    const day = (d: number): { date: string } => ({ date: `2026-03-0${d}` });
    const orders = {
      name: 'Orders',
      columns: [
        ...[{ name: 'Order' }, { name: 'State' }, { name: 'Date' }],
        { name: 'Amount', unit: 'EUR', decimals: 2 },
      ],
      rows: [
        ['A-1', 'open', day(9), n(40)],
        ['A-2', 'Cancelled', day(2), n('15.5')],
        ['A-3', 'paid', day(4), n(7)],
        ['A-4', 'cancelled', day(3), n(120)],
        ['A-5', 'paid', day(1), n(33)],
      ],
    };
    const made = await madeFile({ kind: 'xlsx', sheets: [orders] });
    const [sheet, main] = ['xl/worksheets/sheet1.xml', 'xl/workbook.xml'];
    const put = (part: string, before: RegExp, more: string): string => {
      const text = partsOf(made).get(part) ?? '';
      assert.match(text, before, part);
      return text.replace(before, (found) => more + found);
    };
    const rules =
      '<conditionalFormatting sqref="D2:D6"><cfRule type="cellIs" priority="1" operator="greaterThan"><formula>30</formula></cfRule></conditionalFormatting>' +
      '<dataValidations count="1"><dataValidation type="decimal" sqref="D2:D6"><formula1>0</formula1><formula2>900</formula2></dataValidation></dataValidations>';
    const [{ name: own } = { name: '' }] = (await openBook(made)).tables;
    // Behind the cells and before the settings of the page, as the format wants it.
    const ruled = withPart(made, sheet, put(sheet, /(?<=<\/sheetData>)/, rules));
    const old = withPart(
      ruled,
      main,
      partsOf(ruled)
        .get(main)
        ?.replace(/<\/definedNames>/, '<definedName name="All">Orders!$A$1:$D$6</definedName>$&') ?? '',
    );
    const gone = [{ field: 'State', op: 'eq' as const, value: 'cancelled' }];
    const byDate = [{ field: 'Date', dir: 'asc' as const }];
    const all = new Map<string, Meant>([
      ['both.xlsx', await changed(old, [{ op: 'arrange', table: own, remove: gone, sort: byDate }])],
      ['gone.xlsx', await changed(old, [{ op: 'arrange', table: own, remove: gone }])],
      ['sorted.xlsx', await changed(old, [{ op: 'arrange', table: own, sort: byDate }])],
    ]);
    const { grid } =
      (await (await openBook(all.get('both.xlsx')?.bytes ?? old)).sheet('Orders')) ?? assert.fail('Orders');
    assert.deepEqual(
      [2, 3, 4, 5].map((row) => grid.shown(grid.find(row, 1))),
      ['A-5', 'A-3', 'A-1', ''],
    );
    assert.match(partsOf(all.get('both.xlsx')?.bytes ?? old).get(main) ?? '', /Orders!\$A\$1:\$D\$4</);
    assert.deepEqual(await told(all), []);
  });

  it('second.follow: sums that go with their rows, and totals and other sheets that read all of them', async () => {
    const all = new Map<string, Meant>();
    const noLamps = [{ field: 'Item', op: 'eq' as const, value: 'Lamp' }];
    const byQty = [{ field: 'Qty', dir: 'asc' as const }];
    // Of 10 rows the 3 with lamps go. The others are 36 pieces for 1,439.50.
    const left = {
      ...{ 'Data!B10': 36, 'Data!D10': 1439.5, 'Data!E10': 0, 'Summary!B1': 1439.5, 'Summary!B2': 36 / 7 },
    };
    for (const file of ['formats.xlsx', 'validations.xlsx', 'custom-xml.xlsx', 'macro.xlsm', 'table.xlsx']) {
      const old = fixture(file);
      const { id: table } = (await tablesIn(old))[0] ?? assert.fail('it has a table');
      const more = file === 'table.xlsx' ? { 'Summary!B4': 36, 'Summary!C4': 502 } : {};
      const both = await changed(old, [{ op: 'arrange', table, remove: noLamps, sort: byQty }], {
        name: file,
      });
      const sorted = await changed(old, [{ op: 'arrange', table, sort: byQty }], { name: file });
      all.set(`both-${file}`, { bytes: both.bytes, worked: { ...left, ...more } });
      // The totals are what they were. Only the count of the lamps is worked out again.
      all.set(`sorted-${file}`, { bytes: sorted.bytes, worked: { 'Data!D13': 1823.75, 'Data!E13': 3 } });
      assert.deepEqual(await both.at('Data', 'D10'), '=SUM(D2:D8)');
    }
    assert.deepEqual(await told(all), []);
  });

  it('second.drawn: a chart reads the rows as they stand now, with the points that its cells show', async () => {
    const [old, name] = [fixture('chart.xlsx'), 'chart.xlsx'];
    const { id: table } = (await tablesIn(old))[0] ?? assert.fail('it has a table');
    const remove = [{ field: 'Item', op: 'eq' as const, value: 'Lamp' }];
    const sort = [{ field: 'Qty', dir: 'asc' as const }];
    const arranged = async (how: object): Promise<Buffer> =>
      (await changed(old, [{ op: 'arrange', table, ...how }], { name })).bytes;
    // Names and amounts by hand, from the pieces and prices of the sales sheet.
    const [upper, lower] = [
      ['Lamp 78', 'Chair 160', 'Desk 240', 'Lamp 212.5'],
      ['Shelf 192', 'Rug 273', 'Lamp 93.75', 'Vase 96', 'Clock 231', 'Stool 247.5'],
    ];
    const meant: Record<string, [bytes: Buffer, points: string[]]> = {
      'gone.xlsx': [
        await arranged({ remove }),
        ['Chair 160', 'Desk 240', 'Shelf 192', 'Rug 273', 'Vase 96', 'Clock 231', 'Stool 247.5'],
      ],
      'sorted.xlsx': [
        await arranged({ sort }),
        [
          ...['Desk 240', 'Chair 160', 'Shelf 192', 'Lamp 78', 'Lamp 93.75', 'Rug 273', 'Clock 231'],
          ...['Vase 96', 'Stool 247.5', 'Lamp 212.5'],
        ],
      ],
      'behind.xlsx': [await withRows(old, 1), [...upper, ...lower, 'new x 4']],
      'between.xlsx': [await withRows(old, 1, 5), [...upper, 'new x 4', ...lower]],
    };
    const back = await savedAgain(new Map(Object.entries(meant).map(([file, [bytes]]) => [file, bytes])));
    for (const [file, [bytes, points]] of Object.entries(meant)) {
      const [names, amounts] = ['A', 'D'].map((c) => `Data!$${c}$2:$${c}$${points.length + 1}`);
      assert.deepEqual(chartIn(bytes), [`${names}: none`, `${amounts}: none`], file);
      const cut = (i: number): string => points.map((p) => p.split(/ (?=[\d.]+$)/)[i]).join(', ');
      assert.deepEqual(
        chartIn(back.get(file) ?? assert.fail(file)),
        [`${names}: ${cut(0)}`, `${amounts}: ${cut(1)}`],
        file,
      );
    }
  });

  it('second.pivot: the source of a pivot table holds the rows that are there now', async () => {
    const old = fixture('pivot.xlsx');
    const { id: table } = (await tablesIn(old))[0] ?? assert.fail('it has a table');
    const remove = [{ field: 'Item', op: 'eq' as const, value: 'Lamp' }];
    const gone = await changed(old, [{ op: 'arrange', table, remove }], { name: 'pivot.xlsx' });
    const all = new Map([
      ['gone.xlsx', gone.bytes],
      ['between.xlsx', await withRows(old, 2, 5)],
    ]);
    const sources = (from: ReadonlyMap<string, Buffer>): Promise<(string | undefined)[]> =>
      Promise.all(
        [...all.keys()].map(async (name) =>
          (await saidIn(from.get(name) ?? assert.fail(name))).get('source of the pivot table'),
        ),
      );
    assert.deepEqual(await sources(all), ['Data!A1:C8', 'Data!A1:C13']);
    assert.deepEqual(await sources(await savedAgain(all)), ['Data!A1:C8', 'Data!A1:C13']);
  });

  it('second.broken: a file that is broken on purpose is found, whether it opens or not', async () => {
    const [good, worked] = [await withRows(fixture('table.xlsx'), 1), salesWith(1)];
    const sheet = 'xl/worksheets/sheet1.xml';
    const changedPart = (part: string, from: string | RegExp, to: string): Buffer => {
      const text = partsOf(good).get(part) ?? '';
      assert.notEqual(text.replace(from, to), text, `${part} holds ${String(from)}`);
      return withPart(good, part, text.replace(from, to));
    };
    const broken = new Map<string, Buffer>([
      ['cut.xlsx', good.subarray(0, good.length - 400)],
      ['row-not-closed.xlsx', changedPart(sheet, '</row>', '')],
      ['no-such-text.xlsx', changedPart(sheet, /t="s"><v>\d+/, 't="s"><v>999')],
      ['short-sum.xlsx', changedPart(sheet, 'SUM(D2:D12)', 'SUM(D2:D11)')],
      ['old-number.xlsx', changedPart(sheet, '<v>78</v>', '<v>79</v>')],
      ['short-table.xlsx', changedPart('xl/tables/table1.xml', 'ref="A1:E12"', 'ref="A1:E11"')],
      ['other-format.xlsx', changedPart(sheet, /(<c r="D12") s="\d+"/, '$1')],
    ]);
    const back = await savedAgain(broken);
    assert.deepEqual(
      [...broken.keys()].filter((name) => !back.has(name)),
      ['cut.xlsx'],
    );
    const meant = await saidIn(good);
    const more = { ...worked, 'Summary!B4': 57, 'Summary!C4': 563.5 };
    const found = async (name: string): Promise<string> =>
      differences(meant, await saidIn(back.get(name) ?? Buffer.alloc(0)), { worked: more }).join('\n');
    assert.match(await found('row-not-closed.xlsx'), /^Data!A2 value: text Lamp > nothing$/m);
    assert.match(await found('no-such-text.xlsx'), /^Data!A1 value: text Item > /m);
    assert.match(await found('short-sum.xlsx'), /^Data!D14 value: number 1827.75 > number 1823.75$/m);
    assert.match(await found('short-table.xlsx'), /^table Sales: Data!A1:E12, .* > Data!A1:E11, /m);
    assert.match(await found('other-format.xlsx'), /^Data!D12 format: 0.00 > $/m);
    // A number that we left as it was although it is another one now shows against what we wrote ourselves.
    const old = await saidIn(broken.get('old-number.xlsx') ?? Buffer.alloc(0));
    const now = await saidIn(back.get('old-number.xlsx') ?? Buffer.alloc(0));
    assert.deepEqual(differences(old, now, { worked: more }), ['Data!D2 value: number 79 > number 78']);
  });
});

/** Every value of the first sheet with its place. A text file has no formats that could be compared. */
async function valuesIn(bytes: Buffer, name: string): Promise<string[]> {
  const book = await openBook(bytes, name);
  const { grid } = (await book.sheet(book.entries[0]?.name ?? '')) ?? assert.fail('it has a sheet');
  const out: string[] = [];
  grid.each({ top: 1, left: 1, bottom: 1000, right: 100 }, (cell) => {
    const { kind, text } = grid.value(cell);
    if (kind !== 'empty') out.push(`${grid.refOf(cell)} ${kind} ${text}`);
  });
  return out;
}
