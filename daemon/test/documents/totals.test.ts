import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signOf } from '../../src/documents/totals.ts';
import type { SheetQuery } from '../../src/documents/types.ts';
import { type Content, oneSheet } from '../fixtures/workbooks/book.ts';
import { ask, csv, refuses, tablesIn } from './support/books.ts';

const sumOf = (column: string): Omit<SheetQuery, 'table'> => ({
  measures: [{ fn: 'sum', column, as: 's' }],
});
/** The sum of a column of the one table in a file, as a question gets it that says nothing of totals. */
async function summed(bytes: Buffer, column = 'Amount') {
  const [t] = await tablesIn(bytes);
  const r = await ask(bytes, { table: t?.id ?? '', ...sumOf(column) });
  const [[value] = []] = r.rows;
  const sum = typeof value === 'object' && value !== null && 'n' in value ? value.n : null;
  return { sum, exact: r.exact, leftOut: r.totalsLeftOut, notes: r.notes.join('\n'), totals: t?.totals };
}
/** The more likely sum, with a word on the other one. */
const doubts = async (bytes: Buffer, sum: string, other: string): Promise<void> => {
  const r = await summed(bytes);
  assert.deepEqual([r.sum, r.exact, r.totals], [sum, false, 'maybe'], r.notes);
  assert.ok(r.notes.includes(`With it, "s" is ${other}. Say totals: "leave_out"`), r.notes);
};

test('tables.totals: subtotals and a grand total are left out of a sum, wherever they stand and whatever they are called', async () => {
  const parts: Content[][] = [
    ['Region', 'Amount'],
    ['North', 10],
    ['North', 20],
    ['North Total', { f: 'SUBTOTAL(9,B2:B3)', v: 30 }],
    ['South', 5],
    ['South', 7],
    ['South Total', { f: 'SUBTOTAL(9,B5:B6)', v: 12 }],
  ];
  const grand: Content[] = ['Grand Total', { f: 'SUBTOTAL(9,B2:B6)', v: 42 }];
  const all = await summed(oneSheet([...parts, grand]));
  assert.deepEqual([all.sum, all.exact, all.leftOut], ['42', true, ['A4:B4', 'A7:B7', 'A8:B8']]);
  assert.match(all.notes, /3 total rows left out/);
  const without = await summed(
    oneSheet([...parts, ['West', 9], ['West Total', { f: 'SUBTOTAL(9,B8:B8)', v: 9 }]]),
  );
  assert.deepEqual([without.sum, without.exact], ['51', true]);

  const quarters = await summed(
    oneSheet([
      ['Month', 'Amount'],
      ['January', 10],
      ['February', 11],
      ['Q1', { f: 'SUM(B2:B3)', v: 21 }],
      ['April', 24],
      ['May', 25],
      ['Q2', { f: 'SUM(B5:B6)', v: 49 }],
    ]),
  );
  assert.deepEqual([quarters.sum, quarters.exact], ['70', true]);

  for (const [name, text, sum] of [
    ['first', 'Item,Amount\nTotal,60\na,10\nb,20\nc,30\n', '60'],
    ['above each part', 'Item,Amount\nTotal,30\na,10\nb,20\nTotal,12\nc,5\nd,7\n', '42'],
    ['in the second column', 'Shop,Item,Amount\nA,x,11\nA,y,24\nA,Total,35\nB,z,1\n', '36'],
    [
      'German',
      'Region;Amount\nNord;10,1\nNord;8,0\nNord Ergebnis;18,1\nSüd;9,0\nSüd;9,0\nSüd Ergebnis;18,0\nGesamtergebnis;36,1\n',
      '36.1',
    ],
    [
      'French',
      'Poste;Amount\nLoyer;10,5\nPain;2,5\nSous-total;13,0\nBus;4,5\nMétro;1,5\nTotal général;19,0\n',
      '19',
    ],
    ['Spanish', 'Partida;Amount\nPan;10,5\nLuz;2,5\nSuma total;13,0\n', '13'],
    ['Italian', 'Voce;Amount\nPane;10,5\nLuce;2,5\nTotale complessivo;13,0\n', '13'],
    ['Portuguese', 'Item;Amount\nPão;10,5\nLuz;2,5\nTotal geral;13,0\n', '13'],
  ] as const) {
    const r = await summed(csv(text));
    assert.deepEqual([r.sum, r.exact, r.totals], [sum, true, 'marked'], name);
  }
});

test('tables.totals: what is called a total and is not proven is left out with a word, and a name that sums nothing is a row', async () => {
  await doubts(csv('Item,Amount\na,10.4\nb,10.4\nTotal,21\nc,5\n'), '25.8', '46.8');
  await doubts(csv('Shop,Amount\nShell,1.79\nTotal,1.79\nEsso,1.85\n'), '3.64', '5.43');
  // A figure over the rows above it, and no longer over all of them.
  await doubts(
    oneSheet([
      ['Item', 'Amount'],
      ['a', 10],
      ['b', 20],
      ['Mean', { f: 'AVERAGE(B2:B3)', v: 15 }],
      ['c', 7],
    ]),
    '37',
    '52',
  );
  const wine = await summed(csv('Customer,Amount\nAda,5\nBen,12\nTotal Wine,7\nEve,9\n'));
  assert.deepEqual([wine.sum, wine.exact, wine.totals], ['33', true, 'none']);
  assert.match(wine.notes, /1 row with "total" in a longer name .* counts as data: A4:B4/);
  const running = await summed(
    oneSheet([
      ['Day', 'Amount', 'So far'],
      ['a', 1, { f: 'SUM(B$2:B2)', v: 1 }],
      ['b', 5, { f: 'SUM(B$2:B3)', v: 6 }],
      ['c', 2, { f: 'SUM(B$2:B4)', v: 8 }],
    ]),
  );
  assert.deepEqual([running.sum, running.totals], ['8', 'none'], 'a running sum is a figure of its row');
});

test('tables.totals: 30 subtotals are counted where only 20 are named, and a total that is asked for by its name is read', async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `a${i},10\nb${i},${i + 1}\nTotal,${i + 11}`);
  const bytes = csv(`Item,Amount\n${lines.join('\n')}\n`);
  const r = await summed(bytes);
  assert.deepEqual([r.sum, r.leftOut.length], ['765', 20]);
  assert.match(r.notes, /30 total rows left out: .* and 25 more/);
  const [t] = await tablesIn(bytes);
  assert.match(t?.totalsRef ?? '', / and 10 more$/);
  const only = { table: t?.id ?? '', where: [{ field: 'Item', op: 'eq' as const, value: 'Total' }] };
  const named = await ask(bytes, only);
  assert.deepEqual([named.total, named.exact], [30, true]);
  assert.match(named.notes.join(), /The conditions name totals, so these were read: A4:B4/);
  await refuses(ask(bytes, { ...only, totals: 'leave_out' }), /only totals meet these conditions.*"keep"/);
  assert.equal((await ask(bytes, { ...only, totals: 'keep' })).total, 30);
});

test('tables.totals: the words of a total in six languages, at the start or the end of a text', () => {
  const sure =
    'Total,Sub-total,GRAND TOTAL:,Totals 2024,Net total EUR,Summe,Zwischensumme,Gesamt,Umsatz gesamt';
  const more =
    'Sous-total,Total général,Suma,Total de gastos,Totale,Subtotale,Soma,Total -- On-Budget,Receipts: Total,Total geral,合計,Total Q1';
  for (const text of `${sure},${more}`.split(',')) assert.equal(signOf(text)?.isSure, true, text);
  for (const text of ['Total Wine', 'Colgate Total', 'North Total'])
    assert.equal(signOf(text)?.isSure, false, text);
  for (const text of [
    'Tota',
    'Totally',
    'Summer',
    'Sumatra',
    'Gesamtschule Nord 2',
    'Consumer',
    'a total of three',
  ])
    assert.notEqual(signOf(text)?.isSure, true, text);
});

test('tables.totals: a Korean word for a total is one alone, and no part of another word', () => {
  for (const word of ['합계', '소계', '총계', '계', ' 계 '])
    assert.deepEqual(signOf(word), { isSure: true, of: '' }, word);
  assert.deepEqual(signOf('서울 합계'), { isSure: false, of: '서울' });
  for (const word of ['기계', '시계', '세계']) assert.equal(signOf(word), null, word);
});
