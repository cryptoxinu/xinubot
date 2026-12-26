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
  o: { isUntrusted?: boolean; spoil?: (text: string) => string } = {},
): Promise<{ text: string; notes: string[]; asText: string[] }> {
  const old = await openBook(csv(text), 'list.csv');
  const sheet = old.entries[0]?.name ?? '';
  const changes = [
    { op: 'set' as const, sheet, cells: Object.entries(cells).map(([ref, value]) => ({ ref, value })) },
  ];
  const { stated, notes, asText, ...made } = await editBook(csv(text), old, {
    ...{ changes, formulasAsText: o.isUntrusted === true },
  });
  const bytes = o.spoil === undefined ? made.bytes : csv(o.spoil(made.bytes.toString('utf8')));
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
test('csv.days: a day or a time that there is not is refused', async () => {
  const days = 'Name,Day\nAnn,2026-01-05\nBen,2026-01-06\n';
  for (const value of [{ date: '2027-02-29' }, { datetime: '2027-01-05T24:00' }])
    await refuses(changed(days, { B2: value }), /there is no such day or time/);
  assert.match((await changed(days, { B2: { date: '2028-02-29' } })).text, /Ann,2028-02-29/);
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

test('csv.zone: a time keeps the zone of its cell, whether one row changes or the whole column', async () => {
  const hours = ['08', '09', '10'];
  const file = (joint: string, zone: string, of: readonly string[]): string =>
    `ID,Start\n${of.map((h, i) => `${i + 1},2026-03-05${joint}${h}:00:00${zone}\n`).join('')}`;
  const at = (h: string): CellValue => ({ datetime: `2026-03-05T${h}:00:00` });
  for (const [joint, zone] of [
    ['T', 'Z'],
    ['T', '+02:00'],
    [' ', ' UTC'],
    ['T', ''],
  ] as const) {
    const old = file(joint, zone, hours);
    const one = await changed(old, { B3: at('15') });
    assert.equal(one.text, file(joint, zone, ['08', '15', '10']), `one row, "${zone}"`);
    const whole = await changed(old, { B2: at('07'), B3: at('08'), B4: at('09') });
    assert.equal(whole.text, file(joint, zone, ['07', '08', '09']), `the whole column, "${zone}"`);
  }
});
test('csv.zone: a file that comes back without the zone, or with another one, does not pass', async () => {
  const wanted = { B2: { datetime: '2026-03-05T09:00:00' } };
  for (const [zone, other] of [
    ['Z', ' '],
    ['+02:00', '+03:00'],
  ] as const) {
    const old = `ID,Start\n1,2026-03-05T08:00:00${zone}\n`;
    await changed(old, wanted);
    await refuses(
      changed(old, wanted, { spoil: (text) => text.replace(zone, other) }),
      /does not read back/,
      'tool_failed',
    );
  }
});
test('csv.minutes: a time without seconds is read back as what it is, and one minute off is another one', async () => {
  const old = 'ID,Start\n1,2026-03-05T08:00:00\n2,2026-03-05T10:00:00\n';
  const wanted = { B2: { datetime: '2026-03-05T13:20' } };
  assert.match((await changed(old, wanted)).text, /^1,2026-03-05T13:20$/m);
  await refuses(
    changed(old, wanted, { spoil: (text) => text.replace('13:20', '13:21') }),
    /does not read back/,
    'tool_failed',
  );
});
