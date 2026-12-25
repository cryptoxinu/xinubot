import assert from 'node:assert/strict';
import { test } from 'node:test';
import { editBook } from '../../src/documents/edit-book.ts';
import type { CellValue } from '../../src/documents/types.ts';
import { plainSide, verifyBook } from '../../src/documents/verify.ts';
import { csv, openBook, refuses } from './support/books.ts';
import { madeFile } from './support/made.ts';

/** The file after one edit, once the check has read it, and what was said of it. */
async function changed(
  text: string,
  cells: Record<string, CellValue>,
  o: { isUntrusted?: boolean } = {},
): Promise<{ text: string; notes: string[]; asText: string[] }> {
  const old = await openBook(csv(text), 'list.csv');
  const sheet = old.entries[0]?.name ?? '';
  const changes = [
    { op: 'set' as const, sheet, cells: Object.entries(cells).map(([ref, value]) => ({ ref, value })) },
  ];
  const { bytes, stated, notes, asText } = await editBook(csv(text), old, {
    ...{ changes, formulasAsText: o.isUntrusted === true },
  });
  await verifyBook({
    ...{ old, next: await openBook(bytes, 'list.csv'), main: '' },
    ...{ sides: { old: plainSide(csv(text)), next: plainSide(bytes) }, ...stated },
  });
  return { text: bytes.toString('utf8'), notes, asText };
}
const n = (digits: string): CellValue => ({ n: digits });

const PEOPLE = 'Name,Phone,Note\nAnn,+44 20 7946 0000,x\nBen,+44 20 7946 0001,y\n';

test('csv.figures: a telephone number, a dash and a negative figure stay as they are', async () => {
  for (const isUntrusted of [true, false]) {
    const { text, asText } = await changed(
      PEOPLE,
      { B2: '+44 20 7946 0002', C2: '-', C3: '-4,5 %' },
      { isUntrusted },
    );
    assert.equal(text, 'Name,Phone,Note\nAnn,+44 20 7946 0002,-\nBen,+44 20 7946 0001,"-4,5 %"\n');
    assert.deepEqual(asText, []);
  }
});
test('csv.figures: what a spreadsheet would run is closed off, or refused with what is true of it', async () => {
  const { text, asText } = await changed(PEOPLE, { C2: '- see mail', C3: '+1+cmd' }, { isUntrusted: true });
  assert.equal(text, "Name,Phone,Note\nAnn,+44 20 7946 0000,'- see mail\nBen,+44 20 7946 0001,'+1+cmd\n");
  assert.deepEqual(asText, ['Sheet1!C2', 'Sheet1!C3']);
  await refuses(changed(PEOPLE, { C2: '=1+1' }), /is a formula, and a text file holds none/, 'needs_app');
  for (const value of ['- see mail', '@ann'])
    await refuses(
      changed(PEOPLE, { C2: value }),
      /begins with ".", and a spreadsheet .* would take/,
      'needs_app',
    );
});
test('csv.figures: a new file keeps them too', async () => {
  const rows = [['+49 170 1'], ['-'], ['-3'], ['@ann'], ['=1+1']];
  const sheets = [{ name: 'A', columns: [{ name: 'a' }], rows }];
  const made = await madeFile({ kind: 'csv', sheets }, true);
  assert.equal(made.toString('utf8'), "a\r\n+49 170 1\r\n-\r\n-3\r\n'@ann\r\n'=1+1\r\n");
});

test('csv.look: a number is written as the old one was, with its currency, places, groups and brackets', async () => {
  const cases: [column: string[], value: string, is: string][] = [
    [['"$1,234.50"', '$7.25'], '1300', '"$1,300.00"'],
    [['"$1,234.50"', '$7.25'], '-5', '-$5.00'],
    [['(1.50)', '3.25'], '-2.5', '(2.50)'],
    [['(1.50)', '3.25'], '2', '2.00'],
    [['3.25', '(1.50)'], '-2', '(2.00)'],
    [['"1.234,50 €"', '"7,25 €"'], '1300.5', '"1.300,50 €"'],
    [['7.25', '"12,345.00"'], '1300', '"1,300.00"'],
    [['7.25', '1234.00'], '1300', '1300.00'],
    // More places than the old one had are never cut off.
    [['$7.25', '$1.50'], '2.125', '$2.125'],
    [['7.5', '1.25'], '2', '2'],
    [['5%', '7.5%'], '0.08', '8%'],
    [['5.00-', '7.25'], '-3', '3.00-'],
  ];
  for (const [[first = '', second = ''], value, is] of cases) {
    const mark = [first, second, is].some((x) => x.includes('"')) ? ';' : ',';
    const plain = (x: string): string => (mark === ';' ? x.replaceAll('"', '') : x);
    const file = (x: string): string =>
      `Item${mark}Sum\nTea${mark}${plain(x)}\nBread${mark}${plain(second)}\n`;
    const { text, notes } = await changed(file(first), { B2: n(value) });
    assert.equal(text, file(is), `${first} becomes ${value}`);
    assert.deepEqual(notes, []);
  }
});
test('csv.look: every whole percent is written as what it is', async () => {
  const shares = [...Array.from({ length: 1001 }, (_, i) => i), 0.5, 7.5, 12.25];
  const file = (of: (percent: number) => string): string =>
    `Item;Rate\n${shares.map((p) => `x;${of(p)}\n`).join('')}`;
  const cells = Object.fromEntries(
    shares.map((p, i) => [`B${i + 2}`, n(String(Number((p / 100).toFixed(6))))]),
  );
  const { text } = await changed(
    file(() => '1.75%'),
    cells,
  );
  assert.equal(
    text,
    file((p) => `${p}%`),
  );
});
test('csv.look: a look that nobody can carry on is named', async () => {
  const { text, notes } = await changed('Item;Sum\nTea;1.5E+10\nBread;7.25\nMilk;8.5\n', { B2: n('12') });
  assert.equal(text, 'Item;Sum\nTea;12\nBread;7.25\nMilk;8.5\n');
  assert.match(notes.join(), /B2 is written as 12, without the look that "1\.5E\+10" had/);
});
