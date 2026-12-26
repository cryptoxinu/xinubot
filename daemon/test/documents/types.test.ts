import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from '../../src/documents/columns.ts';
import { momentOf } from '../../src/documents/dates.ts';
import { formatOf, shown } from '../../src/documents/formats.ts';
import { Grid, HOLDS, Room, plain } from '../../src/documents/grid.ts';
import type { ColumnInfo, Reading } from '../../src/documents/types.ts';
import { TODAY } from './support/books.ts';

/** A column of a CSV with these texts. */
function column(texts: readonly string[], o: { name?: string; stated?: Reading } = {}) {
  const grid = new Grid(
    'Sheet1',
    { strings: [], formats: [], from1904: false, unverified: false },
    new Room(),
  );
  texts.forEach((t, i) => grid.add(i + 2, 1, HOLDS.text, t));
  const cells = (call: (cell: number) => void): void => {
    for (let i = 0; i < grid.cells; i++) call(i);
  };
  const c = inspect({
    ...{ grid, column: 1, name: o.name ?? 'X', rows: texts.length, cells, isText: true, today: TODAY },
    ...(o.stated === undefined ? {} : { stated: o.stated }),
  });
  return { info: c.info, values: texts.map((_, i) => plain(c.value(grid.find(i + 2, 1)))) };
}
const is = (texts: readonly string[], type: ColumnInfo['type'], values: unknown[], note?: string): void => {
  const c = column(texts);
  assert.deepEqual([c.info.type, c.info.note, c.values], [type, note, values], texts.join(' | '));
};
const n = (...digits: string[]) => digits.map((d) => ({ n: d }));
const d = (...days: string[]) => days.map((date) => ({ date }));

test('types.csv: the decimal mark is settled by the values of the whole column or not at all', () => {
  is(['1.234,50', '1.234', '7'], 'number', n('1234.50', '1234', '7'));
  is(['1,234.50', '1,234', '7'], 'number', n('1234.50', '1234', '7'));
  is(['1.234', '5.678'], 'text', ['1.234', '5.678'], 'ambiguous_decimal');
  is(['1,234', '5,678', '12'], 'text', ['1,234', '5,678', '12'], 'ambiguous_decimal');
  is(['0,125', '1,234'], 'number', n('0.125', '1.234'));
  is(['1.234.567', '1.234'], 'number', n('1234567', '1234'));
  is(['12,5', '12.5'], 'text', ['12,5', '12.5'], 'ambiguous_decimal');
  is(['1 234,5', "2'000,25"], 'number', n('1234.5', '2000.25'));
  is(['-12,50 €', '3 €', '(4,25 €)', '1,00- €'], 'mixed', [
    { n: '-12.5' },
    { n: '3' },
    { n: '-4.25' },
    '1,00- €',
  ]);
  is(['12.5%', '100 %'], 'percent', n('0.125', '1'));
  is(['1e+3', '2.5E-2'], 'number', n('1000', '0.025'));
  is(['12E3', '7E10'], 'text', ['12E3', '7E10']);
  is(["'-12.5", '3.5'], 'number', n('-12.5', '3.5'));
  assert.deepEqual(column(['1.234'], { stated: { column: 'X', decimal: ',' } }).values, n('1234'));
  assert.deepEqual(column(['1.234'], { stated: { column: 'X', decimal: '.' } }).values, n('1.234'));
});

test('types.csv: a mark is no number: a leading zero, a long number, a telephone number, a version', () => {
  is(['00123', '45678'], 'text', ['00123', '45678'], 'leading_zeros');
  is(['4000123412341234', '12'], 'text', ['4000123412341234', '12'], 'long_digits');
  is(['+1 212 555 0123', '+12125550124'], 'text', ['+1 212 555 0123', '+12125550124']);
  is(['1.2.3', '1.10.0'], 'text', ['1.2.3', '1.10.0']);
  is(['5 kg', '6 kg'], 'text', ['5 kg', '6 kg']);
  is(['true', 'FALSE'], 'bool', [true, false]);
});

test('types.csv: the order of a date is settled by the whole column or not at all', () => {
  is(['31.01.2026', '05.04.2026'], 'date', d('2026-01-31', '2026-04-05'));
  is(['01/31/2026', '04/05/2026'], 'date', d('2026-01-31', '2026-04-05'));
  is(['05.04.2026', '06.04.2026'], 'text', ['05.04.2026', '06.04.2026'], 'ambiguous_date');
  is(['31/01/2026', '01/31/2026'], 'text', ['31/01/2026', '01/31/2026'], 'ambiguous_date');
  is(['2026-04-05', '2026/4/6'], 'date', d('2026-04-05', '2026-04-06'));
  is(['13/04/26', '05/04/26'], 'text', ['13/04/26', '05/04/26'], 'ambiguous_date');
  is(['5. März 2026', '6 Apr 2026', 'April 7, 2026'], 'date', d('2026-03-05', '2026-04-06', '2026-04-07'));
  is(['30.02.2026'], 'text', ['30.02.2026']);
  is(['31-May-13', '1-Dec-99', "2 mars '68", '3-Jan-2024'], 'date', [
    ...d('2013-05-31', '1999-12-01', '2068-03-02', '2024-01-03'),
  ]);
  assert.equal(column(['31-May-13', '1-Dec-99']).info.years, '1999-2013', 'a wrong century is seen');
  is(['2026-04-05 08:30', '2026-04-05T21:15:10'], 'datetime', [
    { datetime: '2026-04-05T08:30:00' },
    { datetime: '2026-04-05T21:15:10' },
  ]);
  const zone = column(['2026-04-05T08:30:00Z', '2026-04-06T08:30:00Z']);
  assert.deepEqual(
    [zone.info.type, zone.info.unit],
    ['datetime', 'UTC'],
    'the time is as written, with its zone',
  );
  assert.equal(column(['2026-04-05T08:30:00Z', '2026-04-06T08:30:00+02:00']).info.type, 'text');
  assert.deepEqual(column(['05.04.2026'], { stated: { column: 'X', dates: 'dmy' } }).values, d('2026-04-05'));
});

test('types.csv: a type needs 95 of 100 cells, and the unit is named', () => {
  const most = [...Array.from({ length: 95 }, (_, i) => String(i + 1)), ...Array<string>(5).fill('n/a')];
  assert.deepEqual([column(most).info.type, column(most).info.share], ['number', 0.95]);
  assert.equal(column([...most.slice(1), 'n/a']).info.type, 'mixed');
  assert.equal(column(['1,50 €', '2,50 EUR']).info.unit, 'EUR');
  assert.equal(column(['1,50 €', '2,50 $']).info.note, 'mixed_units');
  assert.equal(column(['1,50', '2,75'], { name: 'Betrag (€)' }).info.unit, 'EUR');
  assert.equal(column(['1.50 $'], { name: 'Price in EUR' }).info.note, 'mixed_units');
  assert.equal(column(['5%', '7']).info.note, 'mixed_units');
  assert.equal(column([]).info.type, 'empty');
});

test('types.cells: a day from a number in both systems, with the false day of 1900 and no zone', () => {
  const of = (serial: string, from1904 = false) => momentOf(serial, from1904);
  assert.deepEqual(of('1'), { date: '1900-01-01' });
  assert.deepEqual(of('59'), { date: '1900-02-28' });
  assert.deepEqual(of('60'), { date: '1900-02-29' });
  assert.deepEqual(of('61'), { date: '1900-03-01' });
  assert.deepEqual(of('46000'), { date: '2025-12-09' });
  assert.deepEqual(of('44538', true), { date: '2025-12-09' });
  assert.deepEqual(of('0', true), { date: '1904-01-01' });
  assert.deepEqual(of('43831.5416666667'), { datetime: '2020-01-01T13:00:00' });
  assert.deepEqual(of('43831.9999999999'), { date: '2020-01-02' });
  for (const no of ['-1', '0', '0.5', '99999999']) assert.equal(of(no), null, no);
});

test('types.cells: a format says what a number counts, and never changes the number', () => {
  const unit = (code: string) => formatOf(164, new Map([[164, code]])).unit;
  assert.equal(unit('#,##0.00 [$€-407]'), 'EUR');
  assert.equal(unit('"$"#,##0.00'), '$');
  assert.equal(unit('[$$-1009]#,##0'), 'CAD');
  assert.equal(unit('0.00" kg"'), 'kg');
  assert.equal(unit('#,##0 "Mio." €'), 'Mio. EUR');
  assert.equal(unit('#,##0,, "Mio." €'), 'EUR', 'the format shortens the number, the cell holds all of it');
  assert.equal(unit('_-* #,##0.00_-;-* #,##0.00_-'), undefined);
  assert.equal(unit('[Red]0.00'), undefined);
  assert.equal(formatOf(44, new Map()).unit, 'local currency');
  assert.equal(formatOf(14, new Map()).kind, 'date');
  assert.equal(formatOf(9, new Map()).kind, 'percent');
  assert.equal(formatOf(164, new Map([[164, 'bad[[']])).code, 'General');
  assert.equal(shown(formatOf(164, new Map([[164, '#,##0.00 [$€-407]']])), '1234.5'), '1,234.50 €');
});
