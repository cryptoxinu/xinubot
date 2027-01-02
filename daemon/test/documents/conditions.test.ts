import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Condition, Op } from '../../src/documents/query/conditions.ts';
import { type Content, makeBook, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, csv, refuses, tablesIn } from './support/books.ts';

/** The first column of the rows that meet one condition. */
async function meeting(bytes: Buffer, field: string, op: Op, value?: Condition['value']) {
  const [t] = await tablesIn(bytes);
  const where = [{ field, op, ...(value === undefined ? {} : { value }) }];
  const r = await ask(bytes, { table: t?.id ?? '', where });
  return {
    rows: r.rows.map((row) => row[0]),
    exact: r.exact,
    notes: r.notes.join('\n'),
    left: r.leftOut.count,
  };
}
const day = (v: number): Content => ({ v, z: 'dd.mm.yyyy' });

test('query.conditions: a part of a day is asked for in the form in which it is told', async () => {
  const bytes = oneSheet([
    ['K', 'Day'],
    ['a', day(41_791)],
    ['b', day(41_800)],
    ['c', day(41_900)],
  ]);
  for (const [field, value, says] of [
    ['Day.month', 6, /told as 2026-03.*use in.*B2 gives \.month as "2014-06"/],
    ['Day.month', 'June', /told as 2026-03/],
    ['Day.quarter', 'Q2', /told as 2026-Q1.*B2 gives \.quarter as "2014-Q2"/],
    ['Day.year', 14, /is a year: give it as 2026.*B2 gives \.year as 2014/],
    ['Day.day', 1, /holds days/],
    ['Day', '01.06.2014', /holds days.*B2 is 2014-06-01/],
    ['Day', '2014-06-31', /holds days/],
  ] as const)
    await refuses(meeting(bytes, field, 'eq', value), says);
  assert.deepEqual((await meeting(bytes, 'Day.month', 'eq', '2014-06')).rows, ['a', 'b']);
  assert.deepEqual((await meeting(bytes, 'Day.month', 'in', ['2014-06', '2015-06'])).rows, ['a', 'b']);
  assert.deepEqual((await meeting(bytes, 'Day.quarter', 'eq', '2014-q3')).rows, ['c']);
  assert.deepEqual((await meeting(bytes, 'Day.month', 'gt', '2014-06')).rows, ['c']);
});

test('query.conditions: texts have no order but those that are written in the order of time', async () => {
  const sizes = csv('K,Size\na,9 cm\nb,80 cm\nc,120 cm\n');
  await refuses(meeting(sizes, 'Size', 'gt', '50'), /holds text, which has no order.*B2 is "9 cm"/);
  await refuses(meeting(sizes, 'K', 'lte', 'b'), /no order/);
  const nine = await meeting(sizes, 'Size', 'eq', 9);
  assert.deepEqual([nine.rows, nine.exact, nine.left], [[], false, 1], '9 cm may be meant');
  const months = csv('K,Month\na,2014-05\nb,2014-06\nc,2015-01\n');
  assert.deepEqual((await meeting(months, 'Month', 'gte', '2014-06')).rows, ['b', 'c']);
  await refuses(meeting(months, 'Month', 'gte', '2014'), /no order/);
});

test('query.conditions: a column that can be read two ways is compared once a question says how', async () => {
  const days = csv('K,Day\na,05/04/2026\nb,06/04/2026\n');
  for (const op of ['eq', 'ne', 'gt'] as const)
    await refuses(meeting(days, 'Day', op, '2026-04-05'), /cannot be compared as it is.*"dmy", "mdy"/);
  await refuses(meeting(days, 'Day', 'in', ['2026-04-05']), /cannot be compared/);
  await refuses(meeting(csv('K;V\na;1.234\nb;5.678\n'), 'V', 'eq', 1234), /decimal: "," or "\."/);
  const table = 'Sheet1!A1:B3';
  await refuses(ask(days, { table, sort: [{ field: 'Day', dir: 'asc' }] }), /cannot be sorted/);
  const read = [{ column: 'Day', dates: 'dmy' as const }];
  const r = await ask(days, { table, read, where: [{ field: 'Day', op: 'eq', value: '2026-04-05' }] });
  assert.deepEqual([r.total, r.exact], [1, true]);
});

test('query.conditions: marks, shares and truths are met in each form or refused', async () => {
  const marks = oneSheet([
    ['K', 'Code'],
    ['a', 815],
    ['b', 'X7'],
    ['c', '0815'],
    ...Array.from({ length: 40 }, (_, i): Content[] => [`k${i}`, `C${i}`]),
  ]);
  const code = await meeting(marks, 'Code', 'eq', '815');
  assert.deepEqual([code.rows, code.left, code.exact], [['a'], 1, false], '0815 may be the same');
  const others = await meeting(marks, 'Code', 'ne', '815');
  assert.equal(others.rows.includes('a'), false);
  const paid = oneSheet([
    ['K', 'Paid', 'Share'],
    ['a', true, { v: 0.07, z: '0%' }],
    ['b', false, { v: 0.02, z: '0%' }],
  ]);
  await refuses(meeting(paid, 'Paid', 'eq', 'yes'), /holds true or false.*B2 is true/);
  assert.deepEqual((await meeting(paid, 'Paid', 'eq', true)).rows, ['a']);
  await refuses(
    meeting(paid, 'Share', 'gt', 5),
    /holds shares: give 5 percent as "5%" or 0\.05.*C2 is 0\.07/,
  );
  assert.deepEqual((await meeting(paid, 'Share', 'gt', '5%')).rows, ['a']);
  assert.deepEqual((await meeting(paid, 'Share', 'lt', 0.05)).rows, ['b']);
  await refuses(meeting(paid, 'Paid', 'gt', true), /true or false/);
});

test('query.conditions: days as text of a bank are days: compared, sorted and grouped as such', async () => {
  const bank = csv('Bank,Closing Date\nA,31-May-13\nB,1-Oct-10\nC,13-Jan-12\nD,28-Dec-01\n');
  const [t] = await tablesIn(bank);
  assert.deepEqual([t?.columns[1]?.type, t?.columns[1]?.years], ['date', '2001-2013']);
  assert.deepEqual((await meeting(bank, 'Closing Date', 'gte', '2012-01-01')).rows, ['A', 'C']);
  const sorted = await ask(bank, { table: t?.id ?? '', sort: [{ field: 'Closing Date', dir: 'asc' }] });
  assert.deepEqual(
    sorted.rows.map((r) => r[0]),
    ['D', 'B', 'C', 'A'],
  );
  // Months without a day are no days, so nothing is under or over one.
  await refuses(meeting(csv('K,M\na,May-13\nb,Jun-12\n'), 'M', 'gte', '2012-01-01'), /no order/);
});

test('query.conditions: a join meets marks in both forms, and columns of two kinds are refused', async () => {
  const joining = (left: Content[], right: Content[]) =>
    ask(
      makeBook({
        sheets: [
          { name: 'Data', rows: [['K', 'Id'], ...left.map((id, i): Content[] => [`r${i}`, id])] },
          { name: 'Other', rows: [['Id', 'Name'], ...right.map((id, i): Content[] => [id, `n${i}`])] },
        ],
      }),
      {
        table: `Data!A1:B${left.length + 1}`,
        lookup: { table: `Other!A1:B${right.length + 1}`, on: ['Id', 'Id'], take: ['Name'] },
      },
    );
  const r = await joining([815, 'X7', 'X8'], ['815', 'X7', 'Y1']);
  assert.deepEqual(
    r.rows.map((row) => row[2]),
    ['n0', 'n1', null],
  );
  await refuses(joining([day(46_000), day(46_001)], [46_000, 46_001]), /no key would meet its partner/);
});

test('query.conditions: a thousandth that is nothing changes no comparison of two times', async () => {
  const at = csv(
    'K,At\na,2026-03-31T08:00:00.000\nb,2026-03-31T08:00:00.001\nc,2026-04-01\nd,2026-04-02T09:30:00\n',
  );
  const eight = '2026-03-31T08:00:00';
  const midnight = '2026-04-01T00:00:00';
  for (const [op, value, is] of [
    ['eq', `${eight}.000`, 'a'],
    ['eq', eight, 'a'],
    ['eq', `${eight}.001`, 'b'],
    ['lt', `${eight}.001`, 'a'],
    ['lt', `${eight}.000`, ''],
    ['gt', `${eight}.000`, 'bcd'],
    ['eq', `${midnight}.000`, 'c'],
    ['gt', `${midnight}.000`, 'd'],
    ['lt', `${midnight}.001`, 'abc'],
    ['lt', `${midnight}.000`, 'ab'],
  ] as const)
    assert.deepEqual((await meeting(at, 'At', op, value)).rows, [...is], `${op} ${value}`);
});

test('query.conditions: true and false are read as such in a long column as in a short one', async () => {
  for (const rows of [21, 22, 200]) {
    const lines = Array.from({ length: rows }, (_, i) => `n${i},${i % 2 === 0 ? 'TRUE' : 'FALSE'}`);
    const bytes = csv(`Name,Paid\n${lines.join('\n')}\n`);
    const [t] = await tablesIn(bytes);
    assert.equal(t?.columns[1]?.type, 'bool', String(rows));
    const paid = await ask(bytes, { table: t?.id ?? '', where: [{ field: 'Paid', op: 'eq', value: true }] });
    assert.equal(paid.total, Math.ceil(rows / 2));
  }
});

test('query.conditions: "no cell is" is said only of a value that none of all the cells holds', async () => {
  const names = Array.from({ length: 20_001 }, (_, i) => `Customer ${i + 1},${i % 2 === 0 ? 'Rom' : 'Oslo'}`);
  const bytes = csv(`Name,City\n${names.join('\n')}\n`);
  for (const n of [20_000, 20_001]) {
    const last = await meeting(bytes, 'Name', 'eq', `Customer ${n}`);
    assert.deepEqual([last.rows, last.exact, last.notes], [[`Customer ${n}`], true, '']);
  }
  const none = await meeting(bytes, 'Name', 'eq', 'Customer 99999');
  assert.deepEqual([none.rows, none.exact], [[], false]);
  assert.match(none.notes, /No cell of "Name" is "Customer 99999"/);
});
