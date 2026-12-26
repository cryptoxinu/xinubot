import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as D from '../../src/documents/decimal.ts';

const of = (s: string): D.Decimal => D.parse(s) ?? assert.fail(`${s} is a number`);

test('decimal: digits stay what they are, whatever a machine would make of them', () => {
  const tenth = of('0.1');
  assert.equal(D.format(Array.from({ length: 10_000 }, () => tenth).reduce(D.add, D.ZERO)), '1000');
  assert.equal(D.format(D.add(of('0.1'), of('0.2'))), '0.3');
  assert.equal(D.format(D.add(of('-5'), of('4.75'))), '-0.25');
  assert.equal(D.format(of('1.5E3')), '1500');
  assert.equal(D.format(of('-25e-4')), '-0.0025');
  assert.equal(D.format(D.average(of('10'), 4)), '2.5');
  assert.equal(D.format(D.average(of('10'), 3)), '3.3333333333333333333');
  assert.equal(D.format(D.average(of('-2'), 3)), '-0.66666666666666666667');
  assert.ok(D.compare(of('10'), of('9.99')) > 0 && D.compare(of('1.0'), of('1')) === 0);
  for (const no of ['', '.', '1,5', '1e99999', 'x', '0x10', '1 2']) assert.equal(D.parse(no), null, no);
});

test('decimal: a cell has the 15 digits a spreadsheet keeps; a longer whole number is no number', () => {
  assert.equal(D.cellDigits('1.1000000000000001'), '1.1');
  assert.equal(D.cellDigits('0.30000000000000004'), '0.3');
  assert.equal(D.cellDigits('1E+17'), '100000000000000000');
  assert.equal(D.cellDigits('4.9406564584124654E-324')?.startsWith('0.000'), true);
  assert.equal(D.cellDigits('123456789012345'), '123456789012345');
  assert.equal(D.cellDigits('123456789012345678'), null);
  assert.equal(D.cellDigits('abc'), undefined);
});

test('decimal: whole tens, whose places are below nothing, are written with their zeros', () => {
  for (const [c, e, text] of [
    [5n, -1, '50'],
    [1n, -2, '100'],
    [-12n, -3, '-12000'],
    [100n, 1, '10'],
    [0n, -2, '0'],
    [5n, 1, '0.5'],
  ] as const)
    assert.equal(D.format({ c, e }), text);
});
