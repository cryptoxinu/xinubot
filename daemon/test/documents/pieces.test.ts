import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Grid, Room } from '../../src/documents/grid.ts';
import { DocFault } from '../../src/documents/limits.ts';
import type { Package } from '../../src/documents/package.ts';
import { readSheet } from '../../src/documents/xlsx/sheet.ts';
import { readXml } from '../../src/documents/xml.ts';

const strings = ['Lamp', 'Desk', 'a text of more than thirteen signs'];
const sheetOf = (rows: string): string =>
  `<?xml version="1.0"?><worksheet xmlns="m"><sheetData>${rows}</sheetData></worksheet>`;

/** What the grid holds after the part came in pieces of this size, and how many cells took the short way. */
async function readIn(xml: string, size: number): Promise<{ cells: unknown[]; short: number }> {
  const bytes = Buffer.from(xml);
  let short = 0;
  async function* pieces(): AsyncGenerator<Buffer> {
    for (let at = 0; at < bytes.length; at += size)
      yield await Promise.resolve(bytes.subarray(at, at + size));
  }
  const p: Pick<Package, 'xml'> = {
    xml: (name, reader) => {
      const { whole } = reader;
      assert.ok(whole);
      const take = (found: RegExpExecArray): void => {
        short++;
        whole.take(found);
      };
      return readXml(name, pieces(), { ...reader, whole: { ...whole, take } });
    },
  };
  const shared = { strings, formats: [], from1904: false, unverified: false };
  const grid = new Grid('Data', shared, new Room());
  await readSheet(p as Package, 'sheet.xml', grid);
  const cells: unknown[] = [];
  grid.each({ top: 1, left: 1, bottom: 99, right: 99 }, (cell, row, column) =>
    cells.push([grid.refOf(cell), grid.value(cell), grid.cell(row, column).formula]),
  );
  return { cells, short };
}

const ROWS = [
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="0" t="s"><v>2</v></c>\n <c r="C1"><v> 12.50 </v></c></row>',
  '<row r="2"><c r="A2" t="str"><f>A1&amp;"x"</f><v>Lampx</v></c><c r="B2"><f>C1*2</f><v>25</v></c><c r="C2" t="b"><v>1</v></c></row>',
  // Of other forms, between those that take the short way.
  `<row r="3"><c t="s" r="A3"><v>1</v></c><c r='B3'><v>3</v></c><c r="C3" ><v>4</v></c><c r="D3"><v>5</v></c></row>`,
  '<row r="4"><c r="A4"/><c r="B4" s="0"></c><c r="C4" t="e"><v>#N/A</v></c><c r="D4" t="str"><v>_x0041_ü€😀 and some more</v></c></row>',
  '<row r="5"><c r="A5"><f t="shared" ref="A5:B5" si="0">A1</f><v>1</v></c><c r="B5"><f t="shared" si="0"/><v>2</v></c><c r="C5"><v></v></c><c r="D5" t="s"><v></v></c></row>',
  // What only looks like a cell.
  '<row r="6"><!-- <c r="A6"><v>9</v></c> --><c r="B6" t="inlineStr"><is><t><![CDATA[<c r="C6"><v>9</v></c>]]></t></is></c><?x <c r="C6"><v>9</v></c> ?><c r="D6"><v>6</v></c></row>',
  '<row r="7"><extLst><c r="A7"><v>9</v></c></extLst><c r="B7"><v>7</v></c></row>',
].join('');

test('types.pieces: a cell that takes the short way holds what the XML parser would have read', async () => {
  const slow = await readIn(sheetOf(ROWS), 1);
  assert.equal(slow.short, 0);
  assert.equal(slow.cells.length, 18);
  assert.ok(!JSON.stringify(slow.cells).includes('"D5"'), 'an empty number of a text is not the first text');
  for (const size of [2, 3, 7, 16, 33, 64, 100, 257, 1000, 1_000_000])
    assert.deepEqual((await readIn(sheetOf(ROWS), size)).cells, slow.cells, `pieces of ${size}`);
  assert.equal((await readIn(sheetOf(ROWS), 1_000_000)).short, 12);
});

test('types.pieces: XML that is not sound, and a cell in a wrong place, are refused on both ways', async () => {
  const one = '<c r="A1"><v>1</v></c>';
  const cases: [string, RegExp][] = [
    [sheetOf(`<row r="1">${one}</rows>`), /no sound XML/],
    [sheetOf(`<row r="1">${one}`), /no sound XML/],
    [`${sheetOf(`<row r="1">${one}</row>`)}${one}`, /no sound XML/],
    [sheetOf(`<row r="1">${one}&nbsp;</row>`), /no sound XML/],
    [sheetOf(`<row r="1">${one}${one}</row>`), /occurs twice/],
    [sheetOf(`<row r="1"><c r="A2"><v>1</v></c></row>`), /outside its row/],
    [sheetOf(`<row r="1"><c r="A1" t="s"><v>3</v></c></row>`), /text that is not there/],
    [sheetOf(`<row r="1"><c r="A1" t="str"><v>${'x'.repeat(1_100_000)}</v></c></row>`), /longer than 1 MB/],
  ];
  for (const [xml, words] of cases)
    for (const size of xml.length > 1000 ? [65_536, 2_000_000] : [1, 2_000_000])
      await assert.rejects(
        readIn(xml, size),
        (e) => e instanceof DocFault && words.test(e.message),
        `${words.source} in pieces of ${size}`,
      );
});
