import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeDeck, makeWord, para, run, table } from '../fixtures/workbooks/docs.ts';
import { readFile } from './support/books.ts';

const cell = (text: string, properties = ''): string =>
  `<w:tc><w:tcPr>${properties}</w:tcPr>${text === '' ? '<w:p/>' : para(text)}</w:tc>`;
const row = (cells: string, properties = ''): string =>
  `<w:tr>${properties === '' ? '' : `<w:trPr>${properties}</w:trPr>`}${cells}</w:tr>`;
const linesOf = async (body: string): Promise<{ lines: string[]; notes: string; exact: boolean }> => {
  const r = await readFile(makeWord({ body }), { part: 'text' });
  return { lines: r.text?.split('\n') ?? [], notes: r.notes?.join('\n') ?? '', exact: r.exact };
};

test('doc.read: in a table with joined cells each number stands under its own column', async () => {
  const head = row(cell('Item') + cell('2024') + cell('2025'));
  const r = await linesOf(
    `<w:tbl>${[
      head,
      row(cell('Rent', '<w:gridSpan w:val="2"/>') + cell('500')),
      row(cell('Heat', '<w:vMerge w:val="restart"/>') + cell('70') + cell('80')),
      row(cell('', '<w:vMerge/>') + cell('71') + cell('81')),
      row(cell('90'), '<w:gridBefore w:val="2"/>'),
      row(cell('Old', '<w:hMerge w:val="restart"/>') + cell('', '<w:hMerge/>') + cell('9')),
      row(cell('Tax') + cell('72') + cell('82'), '<w:gridBefore w:val="0"/>'),
    ].join('')}</w:tbl>`,
  );
  assert.deepEqual(r.lines, [
    '[t1r1] | Item | 2024 | 2025 |',
    '[t1r2] | Rent | ← | 500 |',
    '[t1r3] | Heat | 70 | 80 |',
    '[t1r4] | ↑ | 71 | 81 |',
    '[t1r5] |  |  | 90 |',
    '[t1r6] | Old | ← | 9 |',
    '[t1r7] | Tax | 72 | 82 |',
  ]);
  assert.match(r.notes, /3 places in tables belong to a joined cell/);
  assert.equal(r.exact, true);

  const deck = makeDeck([
    {
      title: 'Figures',
      rows: [
        ['Item', '2024', '2025'],
        ['Rent', '<', '500'],
      ],
    },
  ]);
  assert.match((await readFile(deck, { part: 'text' })).text ?? '', /\| Rent \| ← \| 500 \|/);
});

test('doc.read: boxes to tick are told as yes or no, in each way that Word has made them', async () => {
  const modern = (checked: string): string =>
    `<w:sdt><w:sdtPr><w14:checkbox xmlns:w14="w14"><w14:checked w14:val="${checked}"/></w14:checkbox></w:sdtPr><w:sdtContent>${run(checked === '1' ? '☒' : '☐')}</w:sdtContent></w:sdt>`;
  const old = (state: string): string =>
    `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:default w:val="0"/>${state}</w:checkBox></w:ffData></w:fldChar></w:r>`;
  const sign = (char: string): string => `<w:r><w:sym w:font="Wingdings" w:char="${char}"/></w:r>`;
  const r = await linesOf(
    [
      `<w:p>${modern('1')}${run(' modern')}</w:p>`,
      `<w:p>${modern('0')}${run(' modern')}</w:p>`,
      `<w:p>${old('<w:checked/>')}${run(' old')}</w:p>`,
      `<w:p>${old('')}${run(' old')}</w:p>`,
      `<w:p>${sign('F0FE')}${run(' drawn')}</w:p>`,
      `<w:p>${sign('F0A8')}${run(' drawn')}</w:p>`,
    ].join(''),
  );
  assert.deepEqual(r.lines, [
    ...['[p1] [box: yes] modern', '[p2] [box: no] modern', '[p3] [box: yes] old', '[p4] [box: no] old'],
    ...['[p5] [box: yes] drawn', '[p6] [box: no] drawn'],
  ]);
  assert.match(r.notes, /6 boxes to tick/);
  assert.equal(r.exact, true);
});

test('doc.read: numbers of a list, pictures, charts and equations that are not in the text are counted', async () => {
  const listed = (text: string, id: number): string =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr></w:pPr>${run(text)}</w:p>`;
  const clauses = await linesOf(listed('The rent is due', 1) + listed('The keys', 1));
  assert.match(clauses.notes, /2 paragraphs have a number that the app works out.*7\.3/);
  assert.equal(clauses.exact, false);
  assert.equal((await linesOf(listed('No list', 0))).exact, true);

  const picture = '<w:r><w:drawing><a:blip xmlns:a="a" r:embed="r1"/></w:drawing></w:r>';
  const only = await linesOf(`<w:p>${picture}</w:p>`);
  assert.deepEqual([only.lines, only.exact], [[''], false]);
  assert.match(only.notes, /1 picture was not read/);
  const more = await linesOf(
    `<w:p>${picture}${picture}<w:r><w:drawing><c:chart xmlns:c="c" r:id="r2"/></w:drawing></w:r><m:oMath xmlns:m="m"><m:r><m:t>12</m:t></m:r></m:oMath></w:p>${table([['a', 'b']])}`,
  );
  assert.match(
    more.notes,
    /2 pictures were not read\.\n1 chart or drawing was not read\.\n1 equation is told/,
  );
});
